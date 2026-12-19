// A rises, B falls 600 ms later. Compare repeated peaks, independent of recorder start.
(function(root){
  function measure(samples,rate){
    const sr=8000, len=320, period=1200;
    if(rate<8000 || samples.length<rate*4 || samples.length>rate*45) throw Error('Cần bản thu từ 4 đến 45 giây.');
    const x=new Float32Array(Math.floor(samples.length*sr/rate));
    for(let i=0;i<x.length;i++){
      const pos=i*rate/sr, n=Math.floor(pos), frac=pos-n;
      x[i]=samples[n]*(1-frac)+samples[n+1]*frac;
    }
    function find(up){
      const re=new Float32Array(len), im=new Float32Array(len);
      let norm=0;
      for(let i=0;i<len;i++){
        const t=i/sr, phase=2*Math.PI*((up?800:3000)*t+(up?27500:-27500)*t*t);
        const w=Math.sin(Math.PI*i/len)**2;
        norm+=w*w;re[i]=w*Math.sin(phase);im[i]=w*Math.cos(phase);
      }
      const peaks=[];
      for(let i=0;i+len<x.length;i+=2){
        let a=0,b=0,p=0;
        for(let k=0;k<len;k++){const v=x[i+k];a+=v*re[k];b+=v*im[k];p+=v*v}
        const q=2*(a*a+b*b)/(norm*p+1e-10);
        if(q<0.14 || p<1e-6) continue;
        const t=i/8, last=peaks.at(-1);
        if(last && t-last.t<140){if(last.q<q){last.t=t;last.q=q}}else peaks.push({t,q});
      }
      return peaks;
    }
    const a=find(true),b=find(false), pairs=[];
    for(const p of a){
      const group=b.filter(v=>Math.abs(v.t-p.t-600)<=380);
      if(group.length===1) pairs.push({at:p.t,d:group[0].t-p.t-600,q:Math.min(p.q,group[0].q)});
    }
    const median=arr=>arr.slice().sort((x,y)=>x-y)[Math.floor(arr.length/2)];
    const center=median(pairs.map(p=>p.d));
    const good=pairs.filter(p=>Math.abs(p.d-center)<=4);
    if(good.length<3 || good.length<0.75*pairs.length ||
       good.some(p=>Math.abs(p.at-good[0].at-Math.round((p.at-good[0].at)/period)*period)>12))
      throw Error('Chưa đủ 3 cặp tiếng rõ. Giữ yên điện thoại, thu lại 9 giây và tránh nói chuyện.');
    const delays=good.map(p=>p.d);
    const delta=Math.round(median(delays));
    if(Math.abs(delta)>300)throw Error('Độ lệch ngoài khoảng ±300 ms. Hãy kết nối lại loa rồi đo lại.');
    return {delta,delays,quality:Math.round(100*median(good.map(p=>p.q)))};
  }
  root.syncbeatMeasure=measure;
})(globalThis);
