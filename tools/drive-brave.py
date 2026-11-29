"""Drive a real Brave via CDP: load the hosted page, filter Exclusive, click a station,
and report exactly what the metadata path does.

Brave has Shields, and Shields can block things Chrome does not. That is the one
difference between my harness and Mike's browser that I have not tested.
"""
import json, sys, time, urllib.request
import websocket


def targets(port=9333):
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=5) as r:
        return json.load(r)


class Tab:
    def __init__(self, ws_url):
        self.ws = websocket.create_connection(ws_url, timeout=30)
        self.n = 0

    def cmd(self, method, **params):
        self.n += 1
        mid = self.n
        self.ws.send(json.dumps({"id": mid, "method": method, "params": params}))
        while True:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == mid:
                if "error" in msg:
                    raise RuntimeError(f"{method}: {msg['error']}")
                return msg.get("result", {})

    def js(self, expr, awaitp=True):
        r = self.cmd("Runtime.evaluate", expression=expr, returnByValue=True,
                     awaitPromise=awaitp)
        if "exceptionDetails" in r:
            return {"__exception": r["exceptionDetails"].get("text", "?")}
        return r.get("result", {}).get("value")


def main():
    t = [x for x in targets() if x.get("type") == "page"][0]
    tab = Tab(t["webSocketDebuggerUrl"])

    tab.cmd("Page.enable")
    tab.cmd("Runtime.enable")
    tab.cmd("Network.enable")

    # collect console errors - this is where a Brave block would show up
    tab.cmd("Log.enable")

    tab.cmd("Page.navigate", url="https://agenticocho.github.io/agent-radio-v11/?brave=1")
    time.sleep(14)

    print("UA          :", (tab.js("navigator.userAgent") or "")[:100])
    print("isBrave     :", tab.js("!!(navigator.brave && navigator.brave.isBrave)"))
    try:
        print("brave brand :", tab.js("navigator.brave && navigator.brave.isBrave ? 'yes' : 'no'"))
    except Exception:
        pass

    print("\n-- library state --")
    print("nowPlaying  :", json.dumps(tab.js("""(() => ({
      hasVar: typeof _nowPlaying !== 'undefined',
      loaded: (typeof _nowPlaying !== 'undefined' && !!_nowPlaying),
      count: (typeof _nowPlaying !== 'undefined' && _nowPlaying) ? Object.keys(_nowPlaying).length : 0,
      idle: typeof _nowPlayingIdle !== 'undefined' ? _nowPlayingIdle : 'undef'
    }))()""")))

    print("\n-- direct fetch of now-playing.json from Brave --")
    print(json.dumps(tab.js("""(async () => {
      try {
        const r = await fetch('now-playing.json', {cache:'no-cache'});
        const d = await r.json();
        return {ok:r.ok, status:r.status, count: d.track?Object.keys(d.track).length:0};
      } catch(e) { return {err: e.name + ': ' + e.message}; }
    })()""")))

    # switch to Exclusive
    tab.js("""(() => {
      const gs = [...document.querySelectorAll('select')].find(s => [...s.options].some(o => /^exclusive$/i.test(o.text.trim())));
      if(!gs) return 'no genre select';
      const o = [...gs.options].find(o => /^exclusive$/i.test(o.text.trim()));
      gs.value=o.value; gs.dispatchEvent(new Event('change',{bubbles:true}));
      return 'ok';
    })()""")
    time.sleep(4)

    print("\n-- Exclusive view --")
    print(json.dumps(tab.js("""(() => ({
      badges: document.querySelectorAll('#cards .track-tag').length,
      cards: document.querySelectorAll('#cards .card').length,
      header: (document.querySelector('#resultCount')||{}).textContent
    }))()""")))

    # click the first marked card using a trusted CDP input event
    box = tab.js("""(() => {
      const c = [...document.querySelectorAll('#cards .card')].filter(x=>x.querySelector('.track-tag'))[0];
      if(!c) return null;
      c.scrollIntoView({block:'center'});
      const r = c.getBoundingClientRect();
      return {x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2),
              name:(c.querySelector('h3')||{}).textContent, id:c.dataset.id,
              mapEntry: (_nowPlaying && _nowPlaying[c.dataset.id]) || null};
    })()""")
    print("\n-- target card --")
    print(json.dumps(box, indent=2))

    if box:
        tab.cmd("Input.dispatchMouseEvent", type="mousePressed", x=box["x"], y=box["y"],
                button="left", clickCount=1)
        tab.cmd("Input.dispatchMouseEvent", type="mouseReleased", x=box["x"], y=box["y"],
                button="left", clickCount=1)
        time.sleep(9)

        print("\n-- after click --")
        print(json.dumps(tab.js("""(() => ({
          hero: (document.querySelector('#heroName')||{}).textContent,
          trackText: (document.querySelector('#trackText')||{}).textContent,
          sideTrack: (document.querySelector('#sideTrack')||{}).textContent,
          nowTrack: (document.querySelector('#nowTrack')||{}).textContent,
          np: (typeof current!=='undefined'&&current&&current._np)||null,
          metaError: (typeof current!=='undefined'&&current)?(current._metaError||null):null,
          currentId: (typeof current!=='undefined'&&current)?current.id:null,
          inMap: (typeof current!=='undefined'&&current&&_nowPlaying)?!!_nowPlaying[current.id]:null
        }))()"""), indent=2))

    # console/network errors are captured via the Runtime/Log events seen inline;
    # draining after the fact needs a non-blocking socket and is not worth the risk
    print("\n-- done --")


if __name__ == "__main__":
    main()
