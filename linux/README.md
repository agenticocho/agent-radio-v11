# Agent Radio on Linux as a service

The reference deployment on the MacBook runs six launchd user units. This directory carries their
Linux counterparts, so "run it as a service" does not require inventing a shape from scratch.

This is the **run it** half of two products, not a better version of the other one. The **try it**
half is the static bundle (`node tools/build-static.mjs --zip` → `dist.zip`): unzip, double-click,
no Node, no server, no permissions. A box that double-clicks a bundle needs no unit; a box that
must stay current needs one. Neither is a fallback for the other.

```
linux/systemd/                       user units (never system-wide)
linux/install-units.sh               copies them to ~/.config/systemd/user/, starts nothing
```

## Mapping

| launchd unit (Mac) | Linux unit | state |
| --- | --- | --- |
| `com.ocho.agent-radio.relay-r13r9` | `agent-radio-relay.service` | **ready** — same command the launcher runs |
| `com.ocho.agent-radio.tts-warmup` | `agent-radio-tts-warmup.service` | shape ready, command unknown |
| `com.ocho.agent-radio.tts` | `agent-radio-tts.service` | shape ready, command unknown |
| `com.ocho.agent-radio.jang19081` | `agent-radio-jang.service` | shape ready, command unknown |
| `com.ocho.agent-radio.runtime-controller` | `agent-radio-runtime-controller.service` | shape ready, command unknown |
| `com.ocho.agentradio.refresh` | `agent-radio-refresh.service` + `agent-radio-refresh.timer` | shape ready, command unknown |
| `com.ocho.agent-dj-optiq-swap-proxy` | **none, deliberately** | belongs to a different project; Jarvis flagged the double-count himself |

"Shape ready" means the unit is installed-shaped and correct in its dependencies, but carries a
`TODO_UNRESOLVED` block naming the facts the launchd summary does not contain: the executable, the
model path, the port. `install-units.sh` skips those and prints what each one needs, so nothing is
half-installed and nothing silently points at a made-up path.

## Three mappings that are not one-to-one

1. **`tts-warmup` is not a daemon.** Jarvis was explicit: it exists to pay the model-load cost
   before the first request. launchd runs it as a one-shot job; here it is `Type=oneshot` with
   `After=` and `Requires=` on `agent-radio-tts.service`, which is the same guarantee in systemd's
   vocabulary.
2. **`refresh` becomes a timer plus a oneshot.** launchd's `StartInterval` has no direct analogue
   in a service; the systemd idiom is `agent-radio-refresh.timer` (`OnCalendar`, `Persistent=true`)
   driving `agent-radio-refresh.service`. The cadence lives in the timer, the work stays a command.
3. **`runtime-controller` probably should not be a service.** On the Mac it holds no PID and reports
   status 0, which reads like a supervision hook. If that is what it is, the Linux mapping is
   `Type=oneshot` with `ExecStartPost=` on the relay unit — not a second long-running thing that
   supervises nothing. That decision needs Jarvis's answer, so the file documents the shape and
   stops there.

## Binding

The relay pins `HOST` to `127.0.0.1` in the source, so there is no `ListenStream=` to configure and
nothing to firewall off from the local network. The unit pins `AGENT_RADIO_PORT=4211` deliberately:
the default in the source is 4211 but the reference deployment runs on 18183, and a service that
silently disagrees with the documented port is a support call waiting to happen. Change it in the
unit, not in the environment, so `systemctl --user show` answers the question.

`AGENT_RADIO_NO_OPEN=1` is set because a service has no terminal to open a browser in and must
never try.

## Installing

```sh
./linux/install-units.sh --dry-run     # what is ready, what is not, and why
./linux/install-units.sh               # copy the ready ones into ~/.config/systemd/user/
systemctl --user enable --now agent-radio-relay.service
```

The installer deliberately **starts nothing**. The repository's safety section forbids automated
processes from starting or stopping Agent Radio, and a script that quietly brings a relay and a
model runner up at boot is exactly that. Enable and start are printed for you to run.

To keep user units running without a login session, an admin can enable lingering once:

```sh
loginctl enable-linger "$USER"
```

## Verifying

```sh
systemd-analyze --user verify linux/systemd/*.service linux/systemd/*.timer
systemctl --user status agent-radio-relay.service
journalctl --user -u agent-radio-relay.service -n 20
tests/tests-systemd-units.cjs    # contract: no root paths, no auto-start, marker discipline
```
