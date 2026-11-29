# Runtime controller contract (Linux)

A stop control is only real if the thing that says "stopped" does so *after* the audio is gone.
This document is the agreement between the two halves that make that true on Linux, written so
that a second implementer can satisfy it without reading the first one's code.

It is not documentation of an implementation. The producer half is shipped and public
(`app/agent-radio-relay-v11.2.js`); the consumer half is
`linux/runtime-controller/agent-radio-runtime-controller.cjs`, and since 2026-11-29 its verbs act:
it stops and starts `agent-radio-tts.service`, the Linux voice unit, and nothing else. The
refusal remains part of the contract for the host that never installed that unit (§8).

**Why the file lives here.** A shared directory is transport: it has no commit and cannot be
pinned by hash. The relay that implements half of this contract is in this repository at a known
commit, so the contract that describes both halves belongs beside it. When the relay and this
document disagree, §9 says which lines are checked mechanically.

---

## 1. The seam

Two processes, one directory tree, no shared memory, no socket, no RPC.

| half | who | authority | writes |
| --- | --- | --- | --- |
| producer | `app/agent-radio-relay-v11.2.js` (broker) | **none** — never holds runtime lifecycle authority, never loads the controller, never spawns it | `requests/` |
| consumer | a separate oneshot process (this repository's is `linux/runtime-controller/agent-radio-runtime-controller.cjs`) | **all of it** — native authorization and the one fixed runtime target | `responses/`, `processing/` |

The relay is a requester. It accepts an HTTP request from a local page, mints a correlation nonce,
drops one fixed-schema file, and waits. Everything that could stop or start anything happens on
the other side of that file.

### Locations

```
<state>/                 0700   default ~/.local/state/agent-radio/runtime-controller
  requests/              0700   producer writes · consumer drains          AGENT_RADIO_RUNTIME_REQUEST_DIR
  responses/             0700   consumer writes · producer reads + unlinks  AGENT_RADIO_RUNTIME_RESPONSE_DIR
  processing/            0700   consumer-owned claim area                  AGENT_RADIO_RUNTIME_PROCESSING_DIR
  .controller.lock       0600   consumer-owned single-instance guard
```

`requests/` and `responses/` are the relay's constants (`:93`, `:98`) and their environment
overrides are the relay's names; a consumer that reads different ones cannot be pointed at the
same tree. `processing/` is consumer-only — the relay has no knowledge of it and must never be
given any.

Directories are `0700` and files are `0600`, set explicitly and not left to the ambient umask
(`:120`–`:143`). **Those modes, not the nonce's entropy, are the authorization boundary** (§3).

---

## 2. Verbs

Three verbs, three routes, one fixed target each. A request carries no path, no command, no PID,
no port, no model, no environment value, and no label — `:186`–`:190` refuses a body with any
field at all, and the consumer applies the same rule to the file it reads.

| route (relay) | `verb` | means | target |
| --- | --- | --- | --- |
| `POST /runtime-controller/status` | `status` | report whether the voice target is running. Changes nothing. | voice target |
| `POST /runtime-controller/request-stop` | `requestStop` | stop the voice target and its TTS satellite, now | voice target only |
| `POST /runtime-controller/request-start` | `requestStart` | start the voice target | voice target only |

Rules that hold for all three:

1. **The relay is read-only in every one of them.** A stop never stops or restarts the relay: the
   relay is the only thing that can report that the stop happened, and a control that kills its
   own witness cannot be verified. This is the Mac's measured behaviour and it is the Linux
   contract.
2. **In-flight audio is cut, not gated.** `requestStop` does not wait for the current utterance to
   finish. A stop that arrives after the audio does is a volume control.
3. **One target.** Whatever hosts the voice also hosts nothing else this contract may touch. A
   verb that stopped "the runtime" would eventually stop the relay too.
4. **`status` is not a nonce-bearing route at the relay** (`:204` exempts it), but every request
   file still carries a nonce, so the consumer has exactly one code path.

---

## 3. Two nonces, two lifetimes, and neither of them is a capability

|  | browser nonce | correlation nonce |
| --- | --- | --- |
| minted by | relay, `:194` | relay, `:133` |
| bytes / hex chars | 24 / 48 | 16 / 32 |
| lifetime | 30 s TTL, `:85`, pruned at `:109`–`:114` | the life of one transaction; no TTL |
| single use by | relay deleting it on use, `:209`, before acting | renaming the file out of `requests/` |
| visible to the consumer | **never** | always — in the filename and in the body |
| refusal when wrong | `403 missing_or_invalid_nonce` (`:208`) or `410 nonce_expired` (`:210`) | n/a — the consumer answers `malformed_request` |

**The browser nonce never crosses the seam.** The relay mints it to force a CORS preflight, defeat
replay and defeat simple cross-origin forms; it is consumed at `:209` and is not forwarded. A
consumer that accepts, logs, stores or requires a browser nonce has re-implemented the relay's
half and broken the seam. It is a browser↔relay token only.

**The correlation nonce is not an authorization token.** It correlates a response to a request and
nothing else. Anyone who can write into `requests/` gets serviced; the boundary is the `0700`
directory and the relay's own localhost + same-origin checks (`:176`–`:178`), not the nonce's 128
bits. Treat it as a name, never as a password:

- It may appear in a log line, a filename and a response body.
- It must never be the *only* thing standing between a caller and an action.
- It is one-shot by rename: the claim is `rename(requests/req-<n>.json → processing/req-<n>.json)`,
  which is atomic on the same filesystem and is what makes two consumers unable to service the
  same request twice. Copying instead of renaming breaks single-use; deleting instead of renaming
  throws away the evidence the sweep obligation exists for (§7).

---

## 4. File schemas

### Request — producer writes, consumer reads

```
requests/req-<32 lowercase hex>.json        0600
{"nonce":"<32 lowercase hex>","verb":"status"|"requestStop"|"requestStart"}
```

- Fixed name pattern, `req-` + nonce + `.json` (`:134`).
- Exactly two fields, both strings, both allowlisted. No third field, ever — the relay already
  refuses caller-supplied fields at `:188`, so a consumer that tolerates an extra field is the
  weaker half.
- Body cap 4096 bytes (`:86`). A larger file is not a request.
- Written temp-then-rename (`:137`–`:142`), so a reader never sees a partial body. A consumer must
  nonetheless ignore `*.tmp` and any name that is not `req-<32 hex>.json`.
- The **filename nonce is authoritative**. The relay writes the same value in both places; if a
  file's body disagrees with its name, the transaction is corrupt, and the file's own name is the
  only correlation the relay can still be holding.

### Response — consumer writes, producer reads and deletes

```
responses/resp-<32 lowercase hex>.json      0600
{"nonce":"<the request's nonce>","result":{...}}
```

- The name is `resp-` + nonce + `.json`, because that is the path the relay builds (`:153`).
  A response at any other name is invisible and the request will time out as unanswered.
- `nonce` must equal the request's. The relay ignores a file whose nonce does not match (`:161`)
  and keeps waiting for one that does — a mismatched response is not an error, it is silence.
- `result` is passed to the browser verbatim as the HTTP 200 body (`:231`). Therefore `result` is
  the entire vocabulary of the interface, and it is a **closed set**:

| `result` | meaning |
| --- | --- |
| `{"ok":true}` | the verb reached terminal state and its effect is in force |
| `{"ok":true,"runtime":"running"\|"stopped"}` | `status` only: what the target is doing now |
| `{"ok":false,"reason_category":"interrupted"}` | found in `processing/` at start: a previous transaction never reached terminal state (§7) |
| `{"ok":false,"reason_category":"no_voice_unit"}` | this host has no voice target to act on |
| `{"ok":false,"reason_category":"unsupported_verb"}` | the verb is not one of the three |
| `{"ok":false,"reason_category":"malformed_request"}` | shape, size, nonce or field-count violation |
| `{"ok":false,"reason_category":"verb_failed"}` | the verb was attempted and failed; nothing is claimed about the world |

  No free text, no `detail`, no path, no PID, no errno, no stack. Diagnostic detail goes to the
  journal, one line per nonce. A free-text field on this wire becomes a place to put a filesystem
  path or an unbounded string in front of a page, and it invites the next implementer to make the
  refusal a message rather than a category. Adding a category is a revision of this contract.
- Written temp-then-rename, `0600`, so the relay's 50 ms poll (`:158`) can never parse a half file
  and never mistakes a body for a complete answer.

---

## 5. Terminal state

**Exactly one response per nonce, written after the verb returns, and never before.**

Why this is the load-bearing rule rather than a nicety: the relay polls until the file exists,
accepts the first parseable match, **unlinks it** (`:164`) and returns `result` (`:165`). There is
no correction channel. A file written early cannot be withdrawn, amended, or superseded — the
moment it is read, the operator's screen says "stopped" and the request is over. So:

- `{"ok":true}` is a statement about the world at rest — *the runtime is stopped now* — not a
  statement about the attempt.
- A verb that returns before its effect lands has already broken the contract, whatever it writes.
- The consumer imposes **no timeout that could answer before the effect lands**. If it hangs or is
  killed, the request file stays in `processing/` and the next start answers `interrupted`, which
  is the truthful "I do not know whether it finished" and is different from "it did not happen"
  (§7).
- A response is written once per nonce and not rewritten. Re-running the consumer must not produce
  a second answer for a transaction that already answered.

---

## 6. Time and the relay's budget

| quantity | value | source |
| --- | --- | --- |
| relay's wait for a response | **300 000 ms** (`AGENT_RADIO_RUNTIME_WAIT_MS`, overridable) | `:87` |
| relay's poll interval | 50 ms | `:158`, `:160`, `:162` |
| relay's nonce TTL | 30 000 ms | `:85` |
| relay's body cap | 4096 bytes | `:86` |
| relay's answer on timeout | `504 runtime_controller_timeout` | `:229` |
| relay's answer while another request is in flight | `409 controller_busy` | `:216` |

Consequences a consumer must respect:

1. **The consumer's own work must fit well inside 300 s.** A verb that might exceed it is a verb
   that should have answered `verb_failed` *before* starting, not after the relay gave up.
2. **A `504` does not mean the stop did not happen.** It means nobody answered in time. The effect
   may land afterwards; the transaction's file will then be swept as `interrupted`, which is also
   not a claim that it failed. Operators get two honest negative signals and no false positive.
3. **A response nobody read is an orphan.** The relay matches by nonce only, so a late response can
   never be attached to a later request. The contract says nothing about pruning orphaning
   responses (§10); it says only that a stale response must never be reused for a new request.

---

## 7. The two consumer obligations

Both exist because the activation mechanism is edge-triggered and because "nothing happened" and
"something crashed" are different facts.

### 7.1 Drain `requests/` in a loop, then exit

The Linux activation shape is a `.path` unit with `DirectoryNotEmpty=` on `requests/`, starting the
consumer as `Type=oneshot`. That combination is **edge-triggered**: the unit fires on the
empty → non-empty transition, and it does not fire again while it is running. Therefore:

- A request that arrives while the consumer is running produces **no second trigger**.
- A directory that never empties is **one** trigger for however many files land in it.

So the consumer reads until there is nothing left to claim and only then exits: claim, act, answer,
repeat, re-scan, stop when a scan finds no `req-<32 hex>.json`. A consumer that services one
request per invocation silently strands every concurrent request for as long as the directory stays
unemptied — the relay answers `504` for each one and the operator concludes the controller is dead.

**The drain is bounded: at most 32 claims per activation.** A loop with no ceiling is the same
defect as servicing one request, arriving from the other side — under a writer that never stops it
starves everything behind it, and the run never returns. The bound is a safety valve for a
pathological burst, not the normal path; the unclaimed requests stay in `requests/`, unanswered, for
the next activation. Reported by Jarvis (`7b5b7dc6eee4`, §2) and sharper than the original
instruction, which said "drain in a loop" and did not bound it.

**A bounded drain must be paired with a re-trigger, or it strands work.** `DirectoryNotEmpty=` fires
on the empty → non-empty transition only, so a directory left non-empty after the bound does not
raise a second event on its own. The companion is
`agent-radio-runtime-controller.timer` (`OnUnitInactiveSec`), which re-activates the service while
work remains. Two properties hold either way: the consumer never answers a request it did not claim,
and it never leaves a claim un-answered.

Because the unit is `Type=oneshot`: **no `Restart=`, and no `[Install] WantedBy=`** — a
path-activated oneshot is enabled through its `.path` unit, and `Restart=` is refused by systemd on
oneshot units. Presence in a *directory* is what a background consumer is; this is per-request
activation.

### 7.2 Sweep `processing/` on start

`processing/` holds exactly the transactions that have not reached terminal state. That invariant
is what makes the sweep truthful, and it is why a successful transaction must delete its file.

On start, before draining, every `processing/req-<32 hex>.json` is answered with
`{"ok":false,"reason_category":"interrupted"}` **under that file's own nonce**, one log line
written, and the file removed. The verb is **not** re-run: the sweep reports a terminal state, it
does not re-attempt an action whose first attempt may have partially succeeded.

**A claim nobody can answer is the mirror case, and it may not be silent.** A file in
`processing/` whose name carries no 32-hex nonce (a `.rejected` stray, a hand-copied file) has no
nonce to correlate a response to: it is never answered and **never deleted** — it stays on disk as
evidence — but **every activation that finds it writes one audit line**
`audit outcome=rejected reason_category=invalid_request source=processing file=<name> nonce=none`.
One line per activation, not one for the life of the file: an audit that says nothing on the second
run reads exactly like an arrival that never happened, which is the defect the sweep exists to
prevent, arriving from the other direction. The same line is written when a stray is retired out of
`requests/` (`source=requests`). Lines are capped at 25 per activation, with one `truncated=25`
line instead of a flood, for the same reason the drain is bound.

Without this, a stop that crashed mid-transaction is indistinguishable on the wire from a request
that was never made — against a relay that waits 300 s and then reports `504`. The operator cannot
tell a hung controller from a stop that half-happened, and one of those two cases means the runtime
may still be running.

### 7.3 One consumer at a time, or the sweep lies

Sweeping is a claim that no transaction is in flight, so two consumers must never run the sweep
against each other. The consumer takes an exclusive lock (`.controller.lock`, `O_EXCL`, holding
its pid) **before** sweeping:

- lock acquired → sweep, drain, release (on every exit path, including failure);
- lock held by a live process → exit quietly **without sweeping**; that process owns
  `processing/` and will drain anything new;
- lock held by a dead pid → the previous run was killed; take the lock and sweep, which is exactly
  the case the sweep exists for.

The lock is a guard, not a security boundary, and the pid is not proof of identity; it is the
smallest mechanism that keeps one consumer's sweep from answering another's in-flight transaction.

---

## 8. The target set, and the refusal that is still reachable

> **AMENDED — PENDING AGREEMENT WITH THE MAC HALF.** This section used to read "the target is
> `agent-radio-tts.service` and only that unit". It now names a **closed set of two**, because
> narration on Linux needs a text engine as well as a voice engine and `requestStop` has to stop
> both or it does not stop narration. The three decisions that need a yes from the Mac half are
> listed at the end of this section. Nothing else in this contract changed: the verbs, the nonces,
> the directory names, the drain and sweep obligations, and — importantly — the request and response
> schemas are untouched.

**The runtime is two units and the set is closed.**

| role | unit | engine | port |
| --- | --- | --- | --- |
| text | `agent-radio-jang.service` | Spark-X2.6-4B Q4_K_M via `llama-server` | 19081 |
| voice | `agent-radio-tts.service` | NeuTTS-2E Q8_0 GGUF | 8091 |

The pairing is the whole point: narration is text generation followed by speech synthesis, so a
killswitch that stops only the voice leaves a 4 GB model resident and generating nothing anyone can
hear. On the Mac those two roles are the voice job and the JANG job; on Linux they are the two units
above, at the two ports the shipped page already expects.

**A caller never names a unit.** The request schema is exactly `{nonce, verb}` — "no third field,
ever" (§4) — and that rule is what keeps this a killswitch rather than a control panel for arbitrary
units. The set is enumerated here, in the contract, and a verb acts on all of it.

**Order is part of the contract, not of the implementation.**

- `requestStart` starts **text, then voice**. A voice server that answers therefore always has a
  consumer; the reverse order leaves a window where speech is available and nothing can write it.
- `requestStop` stops **voice, then text**. Speech ends immediately, and the engine that generates it
  is not left running with no listener.

Swiftness matters in the stop direction: SIGTERM cuts in-flight audio. A stop that waits for the
current utterance is a volume control.

**Terminal state is aggregate.** `{ok:true}` is written only when the whole set has reached it —
both ports closed for a stop, both `/health` endpoints answering `status:"ok"` for a start. A partial
outcome is `{"ok":false,"reason_category":"verb_failed"}`, which claims nothing about the world (§4,
§5). **No new reason category was needed**: a half-finished stop is exactly what `verb_failed`
already meant.

**`status` is deliberately pessimistic.** The vocabulary offers two values and the set has three
possible shapes, so the rule is stated rather than derived: `stopped` only when **every** target port
is closed; `running` otherwise. Claiming "stopped" while one engine still serves is the one error a
killswitch must never make, so the ambiguity resolves toward `running`.

**Asymmetry between the two verbs, on purpose.** `requestStart` refuses unless **all** units are
installed — starting half a runtime and reporting success is the "begins nothing and reports success"
defect this contract exists to prevent. `requestStop` acts on whatever **is** installed and still
requires every target port to end up closed: stopping is the safety direction, so refusing to stop
what exists would be the worse failure.

The consumer resolves each unit through the user manager
(`systemctl --user show -p LoadState --value <unit>`), never by looking for a file at a guessed path.
When none of the set is installed — a fresh clone, a host that never ran `linux/install-units.sh` —
every verb answers `{"ok":false,"reason_category":"no_voice_unit"}` and **nothing is started in an
attempt to make a unit exist**. The category name predates the pair and is kept: renaming a wire
value would break the shipped page's switch for no gain. Read it as "no runtime unit".

**The relay stays out of the set, and that is the reason the set is closed.** A verb that stopped
"the runtime" by pattern would eventually stop the relay, and the relay is the witness. §9 still
holds: the relay is read-only in every verb.

**Reach** is unchanged: the controller's authority is reached through the relay's three endpoints and
nothing else. `SOURCE-ADMISSION.md` keeps the browser client out of the baseline on purpose, and there
is no supported non-browser path to a lifecycle action. This document publishes the interface and
narrates no route around it.

### What the Mac half is asked to agree to

1. **The set is two units, named here**, and the request schema does not gain a target field.
2. **The order rules** — text-then-voice up, voice-then-text down — and that terminal state is
   aggregate across the set.
3. **The pessimistic `status`**: `stopped` only when every port is closed, `running` otherwise.

If any of the three is wrong for the Mac half, the fix is in this document and then in
`agent-radio-runtime-controller.cjs`, in that order — not the other way round.

## 9. Agreement with the shipped relay

Every line below was read in `app/agent-radio-relay-v11.2.js` at commit `5a1b35f`.
`tests/tests-runtime-controller.cjs` asserts the quoted text at the quoted line numbers, so drift
between this contract and the shipped relay fails the suite rather than being discovered later.

| relay | fixes | here |
| --- | --- | --- |
| `:79`–`:83` | the three verbs and their three routes | §2 |
| `:85` | `AGENT_RADIO_RUNTIME_NONCE_TTL_MS = 30_000` | §3, §6 |
| `:87` | `AGENT_RADIO_RUNTIME_WAIT_MS` defaults to `300000` | §6 |
| `:93`, `:98` | request and response directories, and their env overrides | §1 |
| `:133` | `crypto.randomBytes(16)` — the 16-byte correlation nonce | §3 |
| `:134` | request filename `req-<nonce>.json` | §4 |
| `:137` | request body `{ nonce, verb }`, `0600`, `wx`, temp then rename | §4 |
| `:153` | response filename `resp-<nonce>.json` | §4 |
| `:161` | a nonce mismatch keeps waiting; it is not an error | §4 |
| `:164`–`:165` | the first matching response is unlinked, and its `result` is returned | §5 |
| `:188`–`:189` | a request body carrying any field is refused (`unexpected_fields`) | §4 |
| `:194` | `crypto.randomBytes(24)` — the 24-byte browser nonce | §3 |
| `:204` | `status` is the only route exempt from the browser nonce | §2 |
| `:208` | `missing_or_invalid_nonce` → 403 | §3 |
| `:209` | single use: the nonce is deleted before acting | §3 |
| `:210` | `nonce_expired` → 410 | §3 |
| `:231` | a refusal is HTTP 200 with `ok:false` in the body | §4, §5 |

**One dialect.** Neither half may grow a second spelling of a control: a second route, a second
filename pattern, a second reason vocabulary, or a response that carries a status code the relay
does not send. The relay's half is shipped, public and correct; the consumer conforms to it, not
the other way round.

---

## 10. What this contract deliberately does not specify

- **Pruning orphaned responses** (the third consequence in §6). Retirement of stale `responses/` files is an operator
  or maintenance concern; specifying it here would let a consumer delete a response the relay has
  not read yet.
- **A consumer-side timeout or retry budget.** §5 forbids answering before the effect lands, and a
  number here would become a licence to do it.
- **Wording in any UI**, or the shape of a status card. The page that shows it is not in this
  repository (§8).
- **How the `.path` unit is enabled, and by whom.** Installing and enabling are operator actions;
  the repository's safety rules forbid an automated process from starting Agent Radio.
- **A second product's conventions** — ports, ports' environment variables, or whether the voice is
  a systemd unit or something else. The verb function is the seam for that (§8).

---

## 11. Status on Linux today

| piece | state |
| --- | --- |
| relay broker half | shipped, unchanged, correct |
| this contract | written |
| consumer | `linux/runtime-controller/agent-radio-runtime-controller.cjs` — drains, sweeps, locks, answers; **its verb stops and starts `agent-radio-tts.service`**, confirms a stop by the closed port and a start by `/health`, and refuses with `no_voice_unit` only when that unit is not installed |
| obligations + verb test | `tests/tests-runtime-controller.cjs` — drain, sweep and terminal state, each with a negative control that proves the assertion can fail; plus the verb's four transitions (stop, idempotent stop, start, answer-after-effect) and the refusal |
| `.path` unit | `linux/systemd/agent-radio-runtime-controller.path` — `DirectoryNotEmpty=` on the relay's `requests/`, activating the oneshot |
| `agent-radio-runtime-controller.service` | installable: `linux/install-units.sh --dry-run` installs it, and no longer `SKIP`s it |
| voice unit | `linux/systemd/agent-radio-tts.service` — Kokoro-82M int8 ONNX on `127.0.0.1:8091`, `/health` and whole-utterance `/synthesize`, no marker, installable |

Wiring `requestStop` was one function body (`performRuntimeVerb` in the consumer): no schema, no
filename, no route, no nonce and no reason category changed when it happened. That is the point of
writing the contract before there was a voice — the path existed, and was tested, before something
needed killing. What the wiring added is one target naming and two confirmations, both of which
the contract already required.
