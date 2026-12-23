import {parentPort,workerData} from 'node:worker_threads';
import {openStore} from '../src/store.js';
import {acceptOffer,dispatchTick} from '../src/dispatch.js';
const s=openStore(workerData.path);
parentPort.postMessage('ready');
parentPort.once('message',()=>{
  try {
    const result=workerData.offer ? acceptOffer(s,workerData.rider,workerData.offer) : dispatchTick(s);
    parentPort.postMessage({result:result||false});
  } catch(e) {parentPort.postMessage({error:e.message});}
  finally {s.db.close();}
});
