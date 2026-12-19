import '../public/phone-signal.js';
import assert from 'node:assert/strict';
for(const rate of [44100,48000])for(const delta of [-285,-85,0,42,156,298,340,null]){
 let seed=42;
 const x=Float32Array.from({length:rate*9},()=>((seed=seed*16807%2147483647)/2147483647-.5)*.025);
 for(let j=0;j<7;j++)for(let b=0;b<2;b++){
   if(b && delta===null)continue;
   const start=Math.round((.125+j*1.2+b*(.6+delta/1000))*rate);
   for(let k=0;k<rate*.04;k++){
     const t=k/rate,y=(b?.09:.18)*Math.sin(Math.PI*t/.04)**2*Math.sin(2*Math.PI*((b?3000:800)*t+(b?-27500:27500)*t*t));
     x[start+k]+=y;x[start+k+300]+=y*.3;
   }
 }
 if(delta===null||delta===340)assert.throws(()=>syncbeatMeasure(x,rate));
 else assert.ok(Math.abs(syncbeatMeasure(x,rate).delta-delta)<=1);
}
assert.throws(()=>syncbeatMeasure(new Float32Array(48000*8),48000));
console.log('PASS phone timing, both signs, echo, noise, missing speaker, silence, out of range');
