importScripts('data.js', 'engine.js');
const units = KiokuEngine.prepare(KIOKU_DATA.units);
self.onmessage = ({data}) => {
  try {
    self.postMessage({result:KiokuEngine.findTeams(units,data.requests,data.options)});
  } catch (error) {
    self.postMessage({error:String(error)});
  }
};
