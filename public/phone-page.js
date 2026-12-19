const statusText=document.querySelector('#state'),info=document.querySelector('#info'),fields=document.querySelector('fieldset');
let round=0, busy=false, chosenRound=0;
async function poll(){
 try{
   const res=await fetch('state',{cache:'no-store'});
   if(!res.ok)throw Error();
   const state=await res.json();
   if(busy)return;
   if(round!==state.round){round=state.round;info.textContent='Thu bản mới trong khi hai loa đang phát nhịp.'}
   fields.disabled=!round||state.done;
   statusText.textContent=state.done?'Đã gửi số đo. Xem kết quả trên PC.':round?'Lượt '+round+' · Thu 9 giây ngay khi nghe tiếng thử':'Đã nối. Bấm “Phát nhịp đo” trên PC.';
 }catch{if(!busy){fields.disabled=true;statusText.textContent='Phiên đã đóng hoặc mất Wi-Fi. Kiểm tra PC và quét lại nếu cần.'}}
}
poll();setInterval(poll,1500);
for(const input of document.querySelectorAll('input')){
 input.onclick=()=>{chosenRound=round};
 input.onchange=async()=>{
   const file=input.files[0];if(!file||busy)return;
   const id=chosenRound||round;
   busy=true;fields.disabled=true;info.textContent='Đang dò tiếng hai loa…';
   try{
     if(file.size>90*1024*1024)throw Error('Tệp lớn quá. Dùng Ghi âm 9 giây nhé.');
     let pcm;
     try{
       const ctx=new OfflineAudioContext(1,1,44100);
       pcm=await ctx.decodeAudioData(await file.arrayBuffer());
     }catch{throw Error('Safari không đọc được tệp này. Thử bản Ghi âm M4A như hướng dẫn bên dưới.')}
     const report=syncbeatMeasure(pcm.getChannelData(0),pcm.sampleRate);
     const res=await fetch('report/'+id,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(report)});
     if(!res.ok)throw Error('Lượt đo đã đổi. Hãy thu lại theo hướng dẫn trên PC.');
     info.textContent='Lệch '+Math.abs(report.delta)+' ms · '+report.delays.length+' cặp tiếng. Xem PC để đo lại.';
   }catch(e){info.textContent=e.message}
   finally{input.value='';busy=false;poll()}
 };
}
