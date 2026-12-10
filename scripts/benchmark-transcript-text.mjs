import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {makeTranscriptText} from '../src/shared/exportFormat.ts';
const previous = (cues) => cues.reduce((text, {text:next}) =>
  text + (/[\p{Script=Latin}\d.!?]$/u.test(text) && /^[\p{Script=Latin}\d]/u.test(next) ? ' ' : '') + next, '').trim();
for (const n of [400, 3000, 10000]) {
  const cues = Array.from({length:n},(_,i)=>({start:i,end:i+0.9,text:i % 4 === 0 ? '这是第' + i + '段文字。' : 'This is an exact local transcript line ' + i + '.'}));
  assert.equal(makeTranscriptText(cues),previous(cues));
  const before=[],after=[];
  function run(fn,dest){ const t=performance.now(); fn(cues); dest.push(performance.now()-t); }
  for(let i=0;i<3;i++) { if(i%2){run(makeTranscriptText,after);run(previous,before);}else{run(previous,before);run(makeTranscriptText,after);} }
  const median=(x)=>x.sort((a,b)=>a-b)[1],a=median(before),b=median(after);
  console.log(JSON.stringify({cues:n,bytes:Buffer.byteLength(makeTranscriptText(cues)),identical:true,beforeMs:+a.toFixed(3),afterMs:+b.toFixed(3),speedup:+(a/b).toFixed(2)}));
}

