/* global importScripts, MilaapEngine */
importScripts('engine.js'); let R = null, id = 0;
onmessage = (e) => {
  const m = e.data;
  try {
    if (m.type === 'analyze') { const an = MilaapEngine.analyze(m.L, m.R); postMessage({ re: m.n, an }, [an.env.buffer, an.low.buffer, an.energy.buffer]); }
    else if (m.type === 'begin') { id = m.id; R = new MilaapEngine.Renderer(m.plan, (c) => postMessage({ chunk: c, id, done: R.done }, [c.buffer])); postMessage({ re: m.n }); }
    else if (m.type === 'song') { if (!R || m.id !== id) throw new Error('CANCELLED'); R.add([m.L, m.R]); postMessage({ re: m.n }); }
  } catch (x) { postMessage({ re: m.n, error: String(x && x.message || x) }); }
};
