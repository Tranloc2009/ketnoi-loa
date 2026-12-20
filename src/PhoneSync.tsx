import {useState,useEffect,useRef} from 'react';
import {QRCodeSVG} from 'qrcode.react';
import {DEFAULT_NATIVE_LOOPBACK_URL,requestCkeyPlacementAdvice} from './audio/nativeBridge';

type Report={delta:number;quality:number;delays:number[]};
type Link={token:string;urls:string[]};
async function local(action:string,token=''){
 const res=await fetch('/phone/'+action,{method:'POST',headers:{'X-Syncbeat':'phone','X-Pair':token},signal:AbortSignal.timeout(6000)});
 if(!res.ok)throw Error('Kiểm tra Wi-Fi, phiên 5 phút hoặc mở lại bản Windows 2.3.0.');
 if(action!=='close')return res.json();
}

export function PhoneSync({start,stop,apply,offset,busy,save,back}:{
 start:()=>Promise<void>;stop:()=>Promise<unknown>;apply:(ms:number)=>Promise<void>;
 offset:number;busy:boolean;save:()=>void;back:()=>void;
}){
 const [link,setLink]=useState<Link>(),[index,setIndex]=useState(0),[seen,setSeen]=useState(false);
 const [status,setStatus]=useState('Đang tạo QR…'),[last,setLast]=useState<Report>();
 const [ready,setReady]=useState(false),[waiting,setWaiting]=useState(false);
 const [ai,setAi]=useState('');
 const active=useRef(0),pending=useRef(false),alive=useRef(true);
 const current=useRef({apply,offset,stop});current.current={apply,offset,stop};
 useEffect(()=>{
   alive.current=true;
   let gone=false,token='',polling=false;
   const timer=window.setTimeout(async()=>{
     try{
       const session:Link=await local('open');token=session.token;
       if(gone){await local('close',token);return}
       setLink(session);setStatus('Quét bằng Camera iPhone trên cùng mạng Wi-Fi riêng. Mã có hiệu lực 5 phút.');
     }catch(e){if(!gone)setStatus(String(e))}
   },100);
   const poll=window.setInterval(async()=>{
     if(!token||gone||polling||pending.current)return;
     polling=true;
     try{
       const state=await local('status',token);
       if(gone||pending.current)return;
       if(state.seen)setSeen(true);
       if(active.current && state.round===active.current && state.report){
         active.current=0;pending.current=true;setWaiting(true);
         try{
           await current.current.stop();
           if(gone)return;
           const report:Report=state.report;
           const value=current.current.offset+report.delta;
           if(Math.abs(value)>300)throw Error('Vượt ±300 ms. Hủy và kết nối lại hai loa.');
           const next=Math.abs(report.delta)<=3?current.current.offset:value;
           await current.current.apply(next);
           setLast(report);setReady(true);setAi('');
           setStatus(Math.abs(report.delta)<=3?'Lệch còn '+Math.abs(report.delta)+' ms. Có thể lưu.':'Đã bù thêm '+Math.abs(report.delta)+' ms cho loa '+(report.delta>0?'trên':'dưới')+'. Hãy đo lại để kiểm chứng.');
         }catch(e){setStatus(String(e))}
         finally{pending.current=false;setWaiting(false)}
       }
     }catch{
       if(!gone){setSeen(false);setStatus('Phiên hết hạn hoặc mất kết nối. Trở về A/B rồi mở lại QR.');
         if(active.current){active.current=0;void current.current.stop()}}
     }finally{polling=false}
   },850);
   return ()=>{gone=true;alive.current=false;clearTimeout(timer);clearInterval(poll);
     if(token)void local('close',token).catch(()=>{});
     if(active.current)void current.current.stop()};
 },[]);
 async function play(){
   if(!link||pending.current)return;
   pending.current=true;setWaiting(true);setReady(false);setAi('');
   try{
     active.current=0;
     await start();
     if(!alive.current){await stop();return}
     const state=await local('arm',link.token);
     active.current=state.round;
     setStatus('Thu 9 giây trên iPhone ngay bây giờ. Tiếng thử kéo dài 30 giây. Giữ trang này mở khi gửi.');
   }catch(e){await stop();setStatus(String(e))}
   finally{pending.current=false;setWaiting(false)}
 }
 async function review(){
   if(!last)return;
   setAi('Đang hỏi dịch vụ CKEY cục bộ (DPAPI)…');
   try{
     const res=await requestCkeyPlacementAdvice({
       metrics:{relativeDeltaMs:last.delta,confidence:last.quality,pointsCount:1,delaysCount:last.delays.length},
       layout:null,includePhoto:false,photoDataUrl:null,
     },DEFAULT_NATIVE_LOOPBACK_URL);
     if(res?.ok&&res.advice){
       setAi(`${res.advice.instructionVi} (${res.advice.reasonVi})`);
     }else{
       setAi(res?.error||'Chưa cấu hình CKEY trong Cài đặt → AI & Kết nối. Phép đo cục bộ vẫn hoạt động đầy đủ.');
     }
   }catch{setAi('Không gọi được dịch vụ CKEY cục bộ. Phép đo cục bộ vẫn hoạt động.')}
 }
 const btn='rounded-xl bg-white/10 px-3 py-2 text-sm disabled:opacity-40';
 return <div className="space-y-3 text-sm">
   <div className="flex items-center gap-3">
   {link&&<div className="bg-white p-2 rounded-xl shrink-0"><QRCodeSVG value={link.urls[index]} size={160} level="M" marginSize={4}/></div>}
   <div className="space-y-2">
   <strong className="text-[#ffb662]">{seen?'Đã kết nối iPhone':'Đo bằng iPhone'}</strong>
   <p role="status">{status}</p>
   {link&&link.urls.length>1&&<select className="bg-black px-2 p-1 rounded" value={index} onChange={e=>setIndex(+e.target.value)}>{link.urls.map((u,i)=><option key={u} value={i}>{new URL(u).hostname}</option>)}</select>}
   </div></div>
   <p className="text-white/70 text-xs">Giảm âm lượng trước khi đo. Điện thoại chỉ gửi số đo qua HTTP nội bộ. Nếu Windows hỏi, chỉ cho phép mạng riêng. Dùng video ngắn hoặc tệp Ghi âm.</p>
   <div className="flex flex-wrap gap-2">
   <button className={btn} disabled={waiting||busy} onClick={back}>Về A/B</button>
   <button className="rounded-xl px-3 py-2 bg-[#ffad51] text-black font-semibold disabled:opacity-40" disabled={!seen||waiting||busy} onClick={play}>{last?'Đo lại':'Phát nhịp đo'}</button>
   <button className={btn} disabled={!ready||busy||waiting} onClick={save}>Lưu cho cặp loa</button>
   </div>
   {last&&<div className="space-y-2"><p>Lần đo vừa rồi · {last.delays.length} cặp · lệch {last.delta} ms · tương quan {last.quality}%</p>
   <details><summary className="cursor-pointer text-orange-300">AI CKEY đánh giá số đo · dùng khóa DPAPI đã cấu hình</summary>
   <p className="my-2 text-xs">Sử dụng khóa CKEY đã thiết lập một lần trong Cài đặt → AI &amp; Kết nối (Windows DPAPI). Không nhập khóa trên trình duyệt.</p>
   <button className={btn} disabled={waiting||!ready||ai.startsWith('Đang hỏi')} onClick={review}>Đánh giá bằng CKEY</button><p>{ai}</p></details></div>}
 </div>
}
