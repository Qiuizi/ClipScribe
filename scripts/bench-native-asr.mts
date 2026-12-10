
/** Compare first-run extraction + native recognition using the same Whisper binary and model.
 * node --import tsx scripts/bench-native-asr.mts <baseline-worktree> <local-model.bin>
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as current from '../src/main/core/asr.ts';

const baseline = process.argv[2];
const localModel = process.argv[3];
if (!baseline || !localModel) throw new Error('Usage: node --import tsx scripts/bench-native-asr.mts <baseline-worktree> <local-model.bin>');
const previous = await import(pathToFileURL(path.resolve(baseline,'src/main/core/asr.ts')).href) as typeof current;
const ff = path.resolve('resources/ffmpeg/ffmpeg.exe');
const cliPath = path.resolve('resources/asr/whisper-cli.exe');
const modelPath = path.resolve(localModel);
const files = fs.readdirSync('tests/fixtures').filter(f=>f.endsWith('.wav'));
assert.equal(files.length,2);
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'clipscribe-bench-native-asr-'));
const median = (xs: number[]) => xs.slice().sort((a,b)=>a-b)[Math.floor(xs.length/2)];
try {
  for (const file of files) {
    const language = file.startsWith('English') ? 'en' : 'zh';
    const results: Record<string, {extractMs:number[]; transcribeMs:number[]; totalMs:number[]}> = {
      baseline: {extractMs:[],transcribeMs:[],totalMs:[]},
      current: {extractMs:[],transcribeMs:[],totalMs:[]},
    };
    let segments = 0;
    for (let round=0;round<3;round++) {
      const implementations = [{name:'baseline',core:previous},{name:'current',core:current}];
      let reference: {language:string;segments:current.AsrSegment[]} | undefined;
      for(const {name,core} of (round % 2 ? implementations.reverse() : implementations)) {
        const wav = path.join(dir, name+'-'+language+'-'+round+'.wav');
        const start = performance.now();
        await core.extractAudio(ff,path.resolve('tests/fixtures',file),wav);
        const extracted = performance.now();
        const result = await core.transcribe(wav,{cliPath,modelPath,language});
        const end = performance.now();
        const value = {language:result.language,segments:result.segments};
        if (reference) assert.deepEqual(value,reference); else reference=value;
        segments = result.segments.length;
        assert.ok(segments > 0);
        results[name].extractMs.push(extracted-start);
        results[name].transcribeMs.push(end-extracted);
        results[name].totalMs.push(end-start);
      }
    }
    const measured = Object.fromEntries(Object.entries(results).map(([name,stage])=>[name,Object.fromEntries(Object.entries(stage).map(([k,x])=>[k,Math.round(median(x))]))]));
    console.log(JSON.stringify({language,segments,model:path.basename(modelPath),resultIdentical:true,...measured}));
  }
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
