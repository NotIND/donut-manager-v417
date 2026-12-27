'use strict';
// Experimental stationary input for the verified modern list-based schema.
// No physics prediction, anti-cheat evasion, fabricated position.
const {aligned}=require('./head');
const SUPPORTED=new Set(['1.26.60']);
const vec=p=>p&&['x','y','z'].every(k=>Number.isFinite(p[k]))?{x:p.x,y:p.y,z:p.z}:null;
const zero2=()=>({x:0,z:0}); // vec2f has x,z in minecraft-data (checked by host codec).
function packet(state,version='1.26.60'){
 const flags=[];
 if(state.sneak)flags.push('sneaking','sneak_down','sneak_current_raw');
 if(state.sneak!==state.sentSneak)flags.push(...(state.sneak?['start_sneaking','sneak_pressed_raw']:['stop_sneaking','sneak_released_raw']));
 if(state.teleport)flags.push('handled_teleport');
 const pitch=state.pitch,yaw=state.yaw,pr=pitch*Math.PI/180,yr=yaw*Math.PI/180;
 const minor=Number(version.split('.')[2]);
 const older=version.startsWith('1.21.')||minor<40;
 const extra=!older&&minor<51?{transaction_presence:false,item_stack_request_presence:false,block_action_presence:false,vehicle_rotation_presence:false,predicted_vehicle_presence:false}:{};
 return {...extra,pitch,yaw,position:{...state.position},move_vector:zero2(),head_yaw:state.headYaw,input_data:older?Object.fromEntries(flags.map(n=>[n,true])):flags,input_mode:'mouse',play_mode:'normal',interaction_model:'crosshair',interact_rotation:{x:pitch,z:yaw},tick:state.tick+1n,delta:{x:0,y:0,z:0},analogue_move_vector:zero2(),camera_orientation:{x:-Math.sin(yr)*Math.cos(pr),y:-Math.sin(pr),z:Math.cos(yr)*Math.cos(pr)},raw_move_vector:zero2()};
}
function attach(client,version,{current=()=>true,onError=()=>{},schedule=setInterval,cancel=clearInterval,lookOnly=false,onLook=()=>{},onCorrection=()=>{}}={}){
 if(!SUPPORTED.has(version)&&(!lookOnly||!require("./bedrock").SUPPORTED.includes(version)))return null;
 const s={position:null,id:null,pitch:0,yaw:0,headYaw:0,tick:0n,sneak:false,sentSneak:false,teleport:false,online:false,paused:false,failed:false,timer:null};
 const own=id=>s.id!=null&&id!=null&&String(s.id)===String(id);
 function stop(){s.online=false;if(s.timer!==null){cancel(s.timer);s.timer=null;}}
 function setPosition(p){const v=vec(p);if(!v)return false;s.position=v;return true;}
 function look(value){
  s.head=value;
  if(!value)return true;
  if(lookOnly)return step()===true;
  return !!(s.online&&!s.dead&&!s.paused&&!s.failed&&s.position);
 }
 function needsLook(head){
  return s.head!==head||!aligned(head,s)||!aligned(head,{yaw:s.headYaw,pitch:s.pitch});
 }
 function step(){if(!current()){stop();return;}if(s.dead||!s.online||s.paused||s.failed||!s.position||client._closed)return;
  if(lookOnly&&!s.head&&!s.teleport)return;
  if(s.head){s.pitch=s.head.pitch;s.yaw=s.headYaw=s.head.yaw;}
  try{const p=packet(s,version);const bytes=client.serializer?.createPacketBuffer({name:'player_auth_input',params:p});if(!Buffer.isBuffer(bytes)||!bytes.length)throw Error('input codec unavailable');if((s.teleport?!s.checkedTeleport:s.head&&!s.checked)&&client.deserializer?.parsePacketBuffer){
   const decoded=client.deserializer.parsePacketBuffer(bytes)?.data;
   if(decoded?.name!=='player_auth_input'||![decoded.params.pitch,decoded.params.yaw].every(Number.isFinite)||Math.abs(decoded.params.yaw-p.yaw)>.001||Math.abs(decoded.params.pitch-p.pitch)>.001)throw Error();
   if(s.teleport){
    const flags=decoded.params.input_data;
    if(!(Array.isArray(flags)?flags.includes('handled_teleport'):flags?.handled_teleport))throw Error();
    s.checkedTeleport=true;
   }
   s.checked=true;
  }
  client.queue('player_auth_input',p);
  if(!current()||client._closed)return false;
  s.tick=p.tick;s.sentSneak=s.sneak;s.teleport=false;
  if(s.head)onLook(s.head);return true;}catch(e){s.failed=true;stop();onError('Bedrock stationary input stopped: serializer or transport rejected the packet.');}
 }
 function start(){if(s.failed||s.timer!==null)return;s.online=true;if(lookOnly){if(s.teleport)step();return;}s.timer=schedule(step,50);s.timer?.unref?.();}
 client.on('start_game',p=>{if(!current())return;s.id=p.runtime_entity_id??null;s.position=null;setPosition(p.player_position);s.pitch=Number.isFinite(p.rotation?.x)?p.rotation.x:0;s.yaw=Number.isFinite(p.rotation?.z??p.rotation?.y)?(p.rotation.z??p.rotation.y):0;s.headYaw=s.yaw;s.paused=!s.position;s.teleport=false;if(s.online&&s.head&&lookOnly)step();});
 client.on('move_player',p=>{
  if(!current()||!own(p.runtime_id))return;
  if(p.ridden_runtime_id!=null&&String(p.ridden_runtime_id)!=='0'){s.paused=true;return;}
  const resume=s.paused,rotation=p.mode==='rotation'||p.mode===3;
  if(!setPosition(p.position)&&!(rotation&&!s.paused&&s.position))return;
  for(const [k,v] of [['pitch',p.pitch],['yaw',p.yaw],['headYaw',p.head_yaw??p.yaw]])
   if(Number.isFinite(v))s[k]=v;
  s.paused=false;
  const teleport=p.mode==='teleport'||p.mode===2,reset=p.mode==='reset'||p.mode===1;
  if(teleport)s.teleport=true;
  if(s.sneak&&(teleport||reset))s.sentSneak=false;
  // A real server teleport needs one acknowledgement even in turn-only mode.
  // Use the supplied position. Do not start a periodic input stream.
  if(lookOnly&&(teleport||s.head&&(resume||reset)))step();
  if(s.head&&(resume||teleport||reset||needsLook(s.head)))
   onCorrection({landed:resume||teleport||reset,confirm:lookOnly&&(teleport||reset)});
 });
 client.on('correct_player_move_prediction',p=>{
  if(!current()||!(p.prediction_type==='player'||p.prediction_type===0)||s.paused||!setPosition(p.position))return;
  const yaw=p.rotation?.z??p.rotation?.y;
  if(Number.isFinite(p.rotation?.x))s.pitch=p.rotation.x;
  if(Number.isFinite(yaw))s.yaw=s.headYaw=yaw;
  if(s.head&&needsLook(s.head))onCorrection({});
 });
 function relocate(p){
  if(!current())return;
  s.position=null;
  s.teleport=false;
  s.paused=!setPosition(p?.position);
  if(s.sneak)s.sentSneak=false;
 }
 client.on('change_dimension',relocate);
 client.on('respawn',p=>{
  if(p?.runtime_entity_id!=null&&!own(p.runtime_entity_id))return;
  relocate(p?.state===0||p?.state==='searching_for_spawn'?null:p);
 });
 client.once('spawn',start);client.once('close',stop);client.once('kick',stop);
 return {look,lookOnly,needsLook,setDead(dead,point){
  s.dead=dead;
  relocate(dead?null:{position:point});
 },setSneak(v,refresh=false){s.sneak=v===true;if(refresh&&s.sneak)s.sentSneak=false;},stop,step,state:s};
}
module.exports={SUPPORTED,packet,attach};
