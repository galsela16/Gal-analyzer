function safeOn(id,ev,fn,opt){var el=document.getElementById(id); if(el){el.addEventListener(ev,fn,opt);} return el;}
const FMIN=20, FMAX=20000;
let viewMin=20, viewMax=20000;
let curBpo=6;
let ISO=[], BANDS=0, R=1;
let peaks=[];
let avgBuf=[], snapCurve=null, lastV=[], lastRefV=[], lastBandDb=[], frozen=false;
let _lastRtaSmoothTime=0;
let rtaVisualDb=[],rtaRefVisualDb=[],refAvgBuf=[],lastRefBandDb=[];
let refCurve=null;
let abA=null, abB=null, abView='off';
let sunMode=false;

// ---- TF Advanced Engine Variables ----
let tfDelayMs = 0;
let tfDelayReady = false;
let tfWorkflowVerified = false;
let tfDelayQualityText = '';
let tfWorkflowVerifying = false;
let tfWorkflowVerifyTimer = null;
let tfTraceCapturePending = false;
let tfTraceCaptureTimer = null;
let tfSweepAcquiring=false;
let tfTraces=[];
const TF_TRACE_COLORS=['#00c8ff','#ffab00','#f030ff','#00f590','#ff285c','#9460ff','#00efff','#ff6a00','#fff000','#8cff00','#ff5088','#6670ff','#00edbc','#ba45ff','#ff65b5','#159fff','#ff8a15','#c8ff00','#e450ff','#00dc70','#ffd500','#35d7ff','#ff30bd','#aa80ff'];
function nextTraceColor(){
  const used=new Set(tfTraces.map(t=>t.color));
  const available=TF_TRACE_COLORS.find(color=>!used.has(color));if(available)return available;
  for(let i=0;;i++){const color='hsl('+((i*137.508)%360).toFixed(3)+', 72%, 65%)';if(!used.has(color))return color;}
}
let tfDelaySamples = 0;
let delaySearchMs = 50;
let dlyDisplayUnit = 'ms';
let dlyDistanceOffsetMs = null;
let dlyDistanceKnownM = 1;
let dlyDistanceCalError = '';
let dlyLastPathResult = null;
let dlyLastSpeakerResult = null;
let showTfPhase = false;
let showTfCoh = false;
let tfViewMode = 'magnitude';
let tfSmoothA = 0.93;   // TF averaging: higher is steadier/slower; lower is faster
let tfCohGate = 0.4;    // Hide phase below this coherence threshold
let tfWorkingAverage=null,tfAverageFrames=0,tfAverageMode='normal',tfAverageLastUpdate=0;
let phaseSub=null, phaseTop=null;  // Phase snapshots: {ph:Float32Array, coh:Float32Array}
let xoverF=90, showXover=false;    // Crossover frequency marker
let alignRecommendation=null;

let TF_FFT_N = 16384;
let tfXr,tfXi,tfYr,tfYi,tfPxx,tfPyy,tfPxyRe,tfPxyIm,tfWin;
function configureTfFft(n){
  cancelTfWorkflowVerification();
  tfCurrentSnapshot.cached=null;computeComplexTf.lastTime=-Infinity;
  TF_FFT_N=Math.max(8192,Math.min(32768,parseInt(n,10)||16384));
  tfXr=new Float32Array(TF_FFT_N); tfXi=new Float32Array(TF_FFT_N);
  tfYr=new Float32Array(TF_FFT_N); tfYi=new Float32Array(TF_FFT_N);
  tfPxx=new Float32Array(TF_FFT_N/2); tfPyy=new Float32Array(TF_FFT_N/2);
  tfPxyRe=new Float32Array(TF_FFT_N/2); tfPxyIm=new Float32Array(TF_FFT_N/2);
  tfWin=new Float32Array(TF_FFT_N);
  for(let i=0;i<TF_FFT_N;i++) tfWin[i]=0.5*(1-Math.cos((2*Math.PI*i)/(TF_FFT_N-1)));
  tfWorkflowVerified=false;
  resetTfWorkingAverage('FFT CHANGED');
  phaseSub=null; phaseTop=null; alignRecommendation=null;
}
configureTfFft(TF_FFT_N);

function buildBands(bpo){
  curBpo=bpo;
  ISO=[];
  const n=Math.max(2,Math.round(Math.log2(viewMax/viewMin)*bpo));
  for(let k=0;k<=n;k++) ISO.push(viewMin*Math.pow(2,k/bpo));
  BANDS=ISO.length;
  R=Math.pow(2,1/(2*bpo));
  peaks=new Array(BANDS).fill(0);
  avgBuf=new Array(BANDS).fill(NaN);
  lastV=new Array(BANDS).fill(0);
  lastRefV=new Array(BANDS).fill(0);
  lastBandDb=new Array(BANDS).fill(-120);
  rtaVisualDb=new Array(BANDS).fill(NaN);
  rtaRefVisualDb=new Array(BANDS).fill(NaN);refAvgBuf=new Array(BANDS).fill(NaN);lastRefBandDb=new Array(BANDS).fill(-120);
  snapCurve=null; frozen=false; _lastRtaSmoothTime=0;
  refCurve=null;
  { const rb=document.getElementById("refCurveBtn"); if(rb){ rb.classList.remove("on"); rb.textContent="Save Before"; } }
  const clr=document.getElementById('freezeBtn'); if(clr){clr.classList.remove('on');clr.textContent="Freeze";}
}
buildBands(6);

function escapeHtml(s){ return String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

const cv = document.getElementById('cv');
const ctx = cv.getContext('2d');
const dot = document.getElementById('dot');
const idle = document.getElementById('idle');
const errBox = document.getElementById('err');
const peakHzEl = document.getElementById('peakHz');
const fbPanel = document.getElementById('fbPanel');
const meterEl = document.getElementById('meter');
const meterFill = document.getElementById('meterFill');
const meterPeak = document.getElementById('meterPeak');
const meterVal = document.getElementById('meterVal');

let audioCtx, analyser, analyserMeter, source, stream, raf;
let analyserRef=null, floatDataRef=null, chReceived=1;
let measChannel=0, refChannel=1, referenceExplicitlyNone=false;
let inputKeepAlive=null,delayCaptureCleanup=null,audioTransition=Promise.resolve();
let workletReady=false;
let floatData;
let timeData, timeDataMeter;
const GEQ=[20,25,31.5,40,50,63,80,100,125,160,200,250,315,400,500,630,800,1000,
           1250,1600,2000,2500,3150,4000,5000,6300,8000,10000,12500,16000,20000];
let tfState='idle', tfSwap=false, tfMic=null, tfRef=null, tfFrames=0, tfResult=null, _tfCorr=0;
let running=false, mode='rta';
let peakHold=true, fbOn=true, avgOn=false;
let avgAlpha=0.90;
let rtaResponseMs=70;
let _v3ToastTimer=null;
let floorDb=-85, ceilDb=-15;
let calib=0;
let fbProm=14;
let lvlPeak=-120, lvlPeakT=0;
let weightMode='Z';
let meterUnit='SPL';
let meterMode='rms';
let activeInId='';
let weightA=null, weightC=null;
let leqSumP=0, leqN=0, splMax=-120;
let dragging=false, dragX0=0, dragX1=0, cursorX=null, eqRtaRangeDrag=null;
const GEN_FADE_IN_SECONDS=1;let genFadeEndsAt=0;
let genType='pink', genOn=false, genGain=null, genSrc=null, genOsc=null;
let genDb=-34, genHz=1000, targetMode='flat';
let targetVisible=false;
let eqMinFreq=40, eqMaxFreq=16000;
let fftSize=16384;
let _pfx=null;

const _D2L_LO=-140, _D2L_STEP=0.05, _D2L_N=Math.round((0-_D2L_LO)/_D2L_STEP)+1;
const _d2l=new Float64Array(_D2L_N);
for(let i=0;i<_D2L_N;i++) _d2l[i]=Math.pow(10,(_D2L_LO+i*_D2L_STEP)*0.1);
function db2lin(db){
  if(db<=_D2L_LO) return 0;
  if(db>=0) return Math.pow(10,db*0.1);
  return _d2l[(db-_D2L_LO)*(1/_D2L_STEP)|0];
}
let _pfxRef=null;
let tfOverlay=false;
let analysisView='rta';
function syncAnalysisView(){
  const selected=mode==='spec'?'spec':analysisView;
  for(const [id,view] of [['v53AnalysisToggle','rta'],['v54MrToggle','mr'],['v54WaterfallToggle','spec'],['v54TfGraphToggle','tf'],['overviewToggle','overview']]){
    const button=document.getElementById(id);button?.classList.toggle('on',selected===view);button?.setAttribute('aria-pressed',String(selected===view));
  }
}
let genSweepLow=20,genSweepHigh=20000;
let genSweepDur=4, sweepTimer=null, sweepStartT=0, genSweepSingleShot=false, genSweepStartTimer=null;
let subTopSourceKind=null;
let rt60State='idle', rt60Samples=[], rt60CutT=0, rtRange=10, rt60Timer=null, rt60ArmTimer=null, rt60CutTimer=null, rt60FinishTimer=null, rtLevel=-6;
let rt60PreviousGenerator=null;
let eqMarks=null;
let eqCurveData=null;
let eqCorrectionVisible=false;
let eqMode='graphic', lastEqCorr=null;
let cutOnly=false;
let tfMode='graphic';
const AREA_COLORS=['#2f9bff','#ffa53b','#ff5cc8','#00f590'];
const AREA_NAMES=["North","South","East","West"];
let areas=[];
let areaState='idle', areaAccum=null, areaFrames=0;
let measState='idle', measAccum=null, measFrames=0;
let areaMeasureTimer=null,eqMeasureTimer=null,tfMeasureTimer=null;
let managedSourceStartTimer=null,managedSourceRestoreTimer=null,managedSweepRestore=null;
let eqPositions=[];
let micCalList=[], activeCalId=null, micCal=null;
const CAL_KEY='rta_miccals';
let specCanvas, specCtx;
// V5.5.33 visual Waterfall history. Each row is a frequency slice;
// rendering uses perspective ridges while the existing analyzer stays untouched.
const wf3d={rows:[],frame:0,maxRows:85,maxHz:20000,intervalMs:120,lastCapture:0};window.wf3d=wf3d;

let fbTrack=new Map();
let fbFrameCounter = 0;
let smoothedDbfs = -120;
let meterUpdateAt=0, meterTextAt=0;

function resize(){
  if(window.workspaceRailAnimating)return;
  const r=cv.getBoundingClientRect();
  const resolution=document.getElementById('displayResolutionBar');
  waterfallGeometry.toolbarTop=Math.max(16,(resolution?.getBoundingClientRect().bottom||r.top)-r.top+12);
  const MAXW=1440, MAXH=760;
  const dpr=Math.max(1, Math.min(window.devicePixelRatio||1, 2, MAXW/Math.max(1,r.width), MAXH/Math.max(1,r.height)));
  const width=Math.round(r.width*dpr),height=Math.round(r.height*dpr);
  if(cv.width===width&&cv.height===height&&ctx.getTransform().a===dpr)return;
  // Keep the last plotted frame visible until the existing draw loop repaints.
  let previous;
  if(running&&cv.width&&cv.height){previous=document.createElement('canvas');previous.width=cv.width;previous.height=cv.height;previous.getContext('2d').drawImage(cv,0,0);}
  cv.width=width;cv.height=height;
  ctx.setTransform(dpr,0,0,dpr,0,0);
  if(previous)ctx.drawImage(previous,0,0,r.width,r.height);
  
  const oldSpec=specCanvas;
  const nc=document.createElement('canvas');
  nc.width=Math.max(2,Math.floor(Math.min(r.width,MAXW)));
  nc.height=Math.max(2,Math.floor(Math.min(r.height,MAXH)));
  const nctx=nc.getContext('2d');
  nctx.fillStyle=sunMode ? '#f8fafc' : '#0d1117'; 
  nctx.fillRect(0,0,nc.width,nc.height);
  if(oldSpec){ try{ nctx.drawImage(oldSpec,0,0,nc.width,nc.height); }catch(_){} }
  specCanvas=nc; specCtx=nctx;
}
window.addEventListener('resize',resize);

safeOn('sunBtn', 'click', function(){
  sunMode = !sunMode;
  document.body.classList.toggle('sun-mode', sunMode);
  window.galNativeHost?.setDayMode?.(sunMode);
  this.classList.toggle('on', sunMode);
  prefSet('rta_sunmode', sunMode ? '1' : '0');
  if(specCtx){
    specCtx.fillStyle = sunMode ? '#f8fafc' : '#0d1117';
    specCtx.fillRect(0,0,specCanvas.width,specCanvas.height);
  }
  if(eqCurveData){
    const ec=document.getElementById('eqCurveCanvas');
    if(ec) drawGEQ(ec,eqCurveData.freqs,eqCurveData.corr);
  }
  if(typeof drawTfPlot==='function') drawTfPlot();
  if(typeof v5SyncRail==='function') v5SyncRail();
});

safeOn('floor', 'input',e=>{
  floorDb=parseFloat(e.target.value);
  document.getElementById('floorVal').textContent=floorDb+'dB';
  prefSet('rta_floor', e.target.value);
});
safeOn('smooth', 'input',e=>{
  const v=parseFloat(e.target.value);
  document.getElementById('smoothVal').textContent=v.toFixed(2);
  // RTA smoothing is applied once, in linear power, with a real-time constant.
  // Keep Web Audio smoothing disabled so it is not applied a second time.
  if(analyser) analyser.smoothingTimeConstant=0;
  prefSet('rta_smooth', e.target.value);
});
safeOn('cal', 'input',e=>{
  calib=parseFloat(e.target.value);
  document.getElementById('calVal').textContent=(calib>=0?'+':'')+calib+'dB';
  prefSet('rta_cal', e.target.value);
  v3UpdateStatus();
});

safeOn('autoCalBtn', 'click', autoCal1kHz);

function autoCal1kHz(){
  if(!running || !analyser){ alert("First turn on the microphone."); return; }
  const choice = prompt("Select calibrator level (SPL):\n1 = 94 dB\n2 = 114 dB", '1');
  if(!choice) return;
  const targetSpl = choice === '2' ? 114 : 94;

  alert("Fit the calibrator to the microphone and run it at 1 kHz.\nClick OK when the signal is steady.");

  analyser.getFloatFrequencyData(floatData);
  const nyq = audioCtx.sampleRate / 2, bins = floatData.length;
  const iLo = Math.floor(950 / nyq * bins), iHi = Math.ceil(1050 / nyq * bins);
  
  let peakVal = -999;
  for(let i=iLo; i<=iHi; i++){ if(floatData[i] > peakVal) peakVal = floatData[i]; }

  if(peakVal < -60){
    alert("A strong enough 1kHz signal was not detected (received: "+peakVal.toFixed(1)+" dBFS).\nMake sure the calibrator is working and connected well.");
    return;
  }

  calib = Math.round(targetSpl - peakVal);
  const slider = document.getElementById('cal');
  slider.value = calib;
  document.getElementById('calVal').textContent = (calib>=0?'+':'')+calib+'dB';
  prefSet('rta_cal', calib);

  alert("✓ Calibration complete!\nMeasured signal: "+peakVal.toFixed(1)+" dBFS\nSPL calibration updated to: +"+calib+' dB');
}

// ---- TF Controls: Auto-Delay, Phase, Coherence (floating bar only) ----

// Event Listeners for TF Quick Floating Bar
safeOn('qbAutoDelay', 'click', tfAutoDelay);
safeOn('qbCoh', 'click', ()=>setTfViewMode('coherence'));
safeOn('qbPhase', 'click', ()=>setTfViewMode('phase'));
safeOn('tfAutoDelayBtn','click',tfAutoDelay);
safeOn('v52AutoDelayBtn','click',tfAutoDelay);
safeOn('phSyncBtn','click',tfAutoDelay);
safeOn('tfCohToggleBtn','click',()=>setTfViewMode('coherence'));
safeOn('tfPhaseToggleBtn','click',()=>setTfViewMode('phase'));


let tfMeasurementProfile='full',tfSubUpperHz=120;
function tfMeasurementBand(){return tfMeasurementProfile==='sub'?{lo:25,hi:tfSubUpperHz}:{lo:Math.max(31.5,eqMinFreq),hi:Math.min(16000,eqMaxFreq)};}
function setTfMeasurementProfile(profile,upper=120){
  if(measureBusy()){v3Toast('Wait for the current measurement before changing the TF range.');return false;}
  tfMeasurementProfile=profile==='sub'?'sub':'full';tfSubUpperHz=Math.max(60,Math.min(250,Number(upper)||120));
  const select=document.getElementById('tfMeasurementProfile'),limit=document.getElementById('tfSubUpper');
  if(select)select.value=tfMeasurementProfile;if(limit){limit.value=String(tfSubUpperHz);limit.disabled=tfMeasurementProfile!=='sub';}
  const label=document.getElementById('tfProCohSub');if(label)label.textContent=tfMeasurementProfile==='sub'?'25–'+tfSubUpperHz+' Hz':'Full range';
  tfCurrentSnapshot.cached=null;tfConfidenceHistory.length=0;resetTfAutoDelay();clearSubTopSnapshots('TF range changed — sync and measure again.');return true;
}
window.setTfMeasurementProfile=setTfMeasurementProfile;window.tfMeasurementBand=tfMeasurementBand;
safeOn('tfMeasurementProfile','change',e=>{if(!setTfMeasurementProfile(e.target.value,document.getElementById('tfSubUpper')?.value))e.target.value=tfMeasurementProfile;});
safeOn('tfSubUpper','change',e=>{if(!setTfMeasurementProfile(tfMeasurementProfile,e.target.value))e.target.value=String(tfSubUpperHz);});
function tfAutoDelay(event){
  const globalBtn=document.getElementById('v52AutoDelayBtn');
  if(!running || !analyserRef){ v3Toast("Start audio with a stereo interface: MIC 1 and REF 2"); return; }
  if(measureBusy()){v3Toast("Another measurement is active - wait for it to end");return;}
  const trigger=event&&event.currentTarget?event.currentTarget:globalBtn;
  pickSource(sourceKind=>{
    if(sourceKind==='sub-sweep'&&tfMeasurementProfile!=='sub')setTfMeasurementProfile('sub',tfSubUpperHz);
    cancelTfWorkflowVerification();
    tfDelayReady=false;tfWorkflowVerified=false;tfDelayQualityText='';
    clearSubTopSnapshots("TF sync is in progress…");
    syncSubTopWorkflowUi();
    syncTfWorkflowUi("<b>Step 1:</b> Running three synchronization checks…");
    runDelayCapture(trigger||globalBtn,(res,silent)=>{
    if(!res || !res.reliable){
      resetTfAutoDelay();
      const fallback=silent==='mic'?"There is no signal in the microphone"
        :silent==='ref'?"No signal on Reference"
        :res&&res.validChecks?"The sync is unstable — "+res.validChecks+"/3 tests matched":"No obvious delay found — try Sweep or Pink Noise";
      const msg=typeof delayFailureText==='function'?delayFailureText(res,silent):fallback;
      syncTfWorkflowUi(msg,'warn');
      const phStatus=document.getElementById('phStatus');if(phStatus)phStatus.textContent=msg;
      v3Toast(msg); return;
    }
    tfDelayMs=res.ms; tfDelaySamples=res.samples; tfDelayReady=true;
    tfDelayQualityText='· '+res.validChecks+"/3 checks · spread "+res.spreadMs.toFixed(2)+'ms';
    clearSubTopSnapshots("TF sync changed — measure sub and top again.");
    syncTfWorkflowUi();
    if(globalBtn){globalBtn.classList.remove('on');globalBtn.classList.add('has-result');globalBtn.textContent=`TF ${tfDelayMs.toFixed(2)} ms`;}
    v3Toast(`Stable TF sync: ${tfDelayMs.toFixed(2)} ms`);
  },{maxDelayMs:delaySearchMs,mode:'tf',signalType:sourceKind,subSweep:tfMeasurementProfile==='sub'});
  },3800,{title:tfMeasurementProfile==='sub'?'Subwoofer sync · Use a low-frequency sweep':'Choose a TF sync signal',allowed:tfMeasurementProfile==='sub'?['sub-sweep','external-sweep']:['pink','sweep','sub-sweep','external','external-sweep']});
}

function resetTfAutoDelay(){
  cancelTfWorkflowVerification();
  tfDelayMs=0;tfDelaySamples=0;tfDelayReady=false;tfWorkflowVerified=false;tfDelayQualityText='';resetTfWorkingAverage('DELAY UNLOCKED');
  clearSubTopSnapshots("TF sync reset. Sync again, then remeasure Sub and Top.");
  syncTfWorkflowUi();
  const globalBtn=document.getElementById('v52AutoDelayBtn');if(globalBtn){globalBtn.classList.remove('on','has-result');globalBtn.textContent="⏱ TF sync";}
}

safeOn('fbSens', 'input',e=>{
  fbProm = 26 - parseFloat(e.target.value);
  document.getElementById('fbSensVal').textContent = fbProm>=15?"Low":fbProm>=10?"Medium":"High";
  prefSet('rta_fbSens', e.target.value);
});
safeOn('peakBtn', 'click',function(){
  peakHold=!peakHold; this.classList.toggle('on',peakHold); peaks.fill(0);
});
safeOn('fbBtn', 'click',function(){
  fbOn=!fbOn; this.classList.toggle('on',fbOn); fbTrack.clear(); fbPanel.innerHTML='';
});
safeOn('avgBtn', 'click',function(){
  avgOn=!avgOn; this.classList.toggle('on',avgOn); avgBuf.fill(NaN); _lastRtaSmoothTime=0;
});
safeOn('freezeBtn', 'click',function(){
  frozen=!frozen;
  if(frozen){ snapCurve=lastV.slice(); this.classList.add('on'); this.textContent="Resume display"; }
  else { snapCurve=null; this.classList.remove('on'); this.textContent="Freeze"; }
});
safeOn('resetPeakBtn','click',()=>{
  peaks.fill(0);
  v3Toast("Peaks reset");
});
document.querySelectorAll('#avgSpeedSeg button').forEach(b=>b.addEventListener('click',function(){
  document.querySelectorAll('#avgSpeedSeg button').forEach(x=>x.classList.remove('on'));
  this.classList.add('on');
  avgAlpha=Math.max(0.5,Math.min(0.995,parseFloat(this.dataset.a)||0.90));
  prefSet('rta_avg_alpha', avgAlpha);
  avgBuf.fill(NaN); _lastRtaSmoothTime=0;
  v3Toast("Averaging speed updated");
}));
function setAnalysisSpeed(name,persist=true){
  const key=['fast','normal','slow'].includes(name)?name:'normal';
  const preset={fast:{rta:35,wf:70,tf:.82,label:'Fast'},normal:{rta:70,wf:120,tf:.93,label:'Normal'},slow:{rta:700,wf:220,tf:.97,label:'Slow'}}[key];
  rtaResponseMs=preset.rta;tfSmoothA=preset.tf;
  if(window.wf3d){
    window.wf3d.intervalMs=preset.wf;
    window.wf3d.maxRows=Math.ceil(10000/preset.wf)+1;
    if(window.wf3d.rows.length>window.wf3d.maxRows)window.wf3d.rows.length=window.wf3d.maxRows;
    window.wf3d.lastCapture=0;
  }
  document.querySelectorAll('[data-analysis-speed]').forEach(x=>x.classList.toggle('on',x.dataset.analysisSpeed===key));
  const out=document.getElementById('analysisSpeedValue');if(out)out.textContent=preset.label;
  const tfSlider=document.getElementById('tfSmooth');if(tfSlider){tfSlider.value=String(Math.round(tfSmoothA*100));tfSlider.dispatchEvent(new Event('input'));}
  avgBuf.fill(NaN);_lastRtaSmoothTime=0;
  if(persist){prefSet('analysis_speed',key);v3Toast("Analysis speed: "+preset.label);}
}
window.setAnalysisSpeed=setAnalysisSpeed;
document.querySelectorAll('[data-analysis-speed]').forEach(b=>b.addEventListener('click',()=>setAnalysisSpeed(b.dataset.analysisSpeed)));
safeOn('pngBtn', 'click',exportPNG);
safeOn('csvBtn', 'click',exportCSV);

function stamp(){ const d=new Date(); const p=n=>(''+n).padStart(2,'0');
  return d.getFullYear()+p(d.getMonth()+1)+p(d.getDate())+'_'+p(d.getHours())+p(d.getMinutes())+p(d.getSeconds()); }
function download(name, blobUrl){
  const a=document.createElement('a'); a.href=blobUrl; a.download=name;
  document.body.appendChild(a); a.click(); a.remove();
}
function exportPNG(){
  if(analysisView==='overview'&&window.GalOverview){download('overview_'+stamp()+'.png',GalOverview.exportCanvas().toDataURL('image/png'));return;}
  const W=cv.clientWidth,H=cv.clientHeight,dpr=Math.min(window.devicePixelRatio||1,2);
  const off=document.createElement('canvas'); off.width=W*dpr; off.height=H*dpr;
  const o=off.getContext('2d'); o.scale(dpr,dpr);
  o.fillStyle=sunMode ? '#f8fafc' : '#0d1117'; 
  o.fillRect(0,0,W,H);
  o.drawImage(cv,0,0,W,H);
  download('rta_'+stamp()+'.png', off.toDataURL('image/png'));
}
function exportCSV(){
  let rows='freq_hz,level_db\n';
  for(let b=0;b<BANDS;b++) rows+=Math.round(ISO[b])+','+lastBandDb[b].toFixed(1)+'\n';
  download('rta_'+stamp()+'.csv', URL.createObjectURL(new Blob([rows],{type:'text/csv'})));
}

safeOn('exportJsonBtn', 'click', exportSessionJson);
safeOn('importJsonBtn', 'click', ()=> document.getElementById('jsonFileInput').click());
safeOn('jsonFileInput', 'change', importSessionJson);

function exportSessionJson(){
  const data = {
    version: 'v5.7.28-shared-frequency-axis',
    timestamp: new Date().toISOString(),
    saves: saves,
    eqPositions: eqPositions.map(p=>({name:p.name, db:Array.from(p.db)})),
    areas: areas.map(a=>({name:a.name, color:a.color, db:Array.from(a.db), show:a.show})),
    dlySpeakers: dlySpeakers,
    dlyAnchor: dlyAnchor,
    micCalList: micCalList,
    activeCalId: activeCalId,
    settings: {
      calib, floorDb, curBpo, fftSize, targetMode, targetVisible, weightMode, sunMode, eqMinFreq, eqMaxFreq
    }
  };
  const jsonStr = JSON.stringify(data, null, 2);
  const blob = new Blob([jsonStr], {type: 'application/json'});
  download('gal_session_'+stamp()+'.json', URL.createObjectURL(blob));
}

function importSessionJson(e){
  const file = e.target.files[0];
  if(!file) return;
  const reader = new FileReader();
  reader.onload = function(evt){
    try {
      const data = JSON.parse(evt.target.result);
      if(!data || typeof data !== 'object'){ throw new Error("Invalid file"); }
      
      if(data.saves) saves = data.saves;
      if(data.eqPositions) eqPositions = data.eqPositions.map(p=>({name:p.name, db:Float32Array.from(p.db)}));
      if(data.areas) areas = data.areas.map(a=>({name:a.name, color:a.color, db:Float32Array.from(a.db), show:a.show!==false}));
      if(data.dlySpeakers) dlySpeakers = data.dlySpeakers;
      if(data.dlyAnchor!==undefined) dlyAnchor = data.dlyAnchor;
      if(data.micCalList) micCalList = data.micCalList;
      if(data.activeCalId!==undefined) activeCalId = data.activeCalId;
      
      if(data.settings){
        const s = data.settings;
        if(s.calib!==undefined){ calib = s.calib; document.getElementById('cal').value = calib; document.getElementById('calVal').textContent=(calib>=0?'+':'')+calib+'dB'; }
        if(s.floorDb!==undefined){ floorDb = s.floorDb; document.getElementById('floor').value = floorDb; document.getElementById('floorVal').textContent=floorDb+'dB'; }
        if(s.targetMode) setTarget(s.targetMode);
        if(s.targetVisible!==undefined){ targetVisible=!!s.targetVisible; prefSet('rta_target_visible_v2',targetVisible?'1':'0'); if(typeof v5SyncTargetToggle==='function')v5SyncTargetToggle(); }
        if(s.eqMinFreq!==undefined||s.eqMaxFreq!==undefined) setEqCorrectionRange(s.eqMinFreq, s.eqMaxFreq, false);
        if(s.sunMode!==undefined){ sunMode = s.sunMode; document.body.classList.toggle('sun-mode', sunMode); document.getElementById('sunBtn').classList.toggle('on', sunMode); }
      }

      persistSaves();
      saveCalStore();
      deriveActiveCal();
      renderSaveList();
      renderEqList();
      renderAreaList();
      renderDlySpk();
      if(eqPositions.length) computeAndShow();
      alert("✓ The session has been loaded successfully!");
    } catch(err) {
      alert("Error loading file: " + err.message);
    }
  };
  reader.readAsText(file);
  e.target.value = '';
}
safeOn('wgtBtn', 'click',function(){
  weightMode = weightMode==='Z'?'A':weightMode==='A'?'C':'Z';
  this.textContent='dB'+weightMode;
  this.classList.toggle('on', weightMode!=='Z');
  document.getElementById('wLbl').textContent=weightMode;
  leqSumP=0; leqN=0; splMax=-120;
  prefSet('rta_wgt', weightMode);
});
safeOn('leqBtn', 'click',()=>{ leqSumP=0; leqN=0; splMax=-120; });
document.querySelectorAll('#unitSeg button').forEach(b=>b.addEventListener('click',function(){
  document.querySelectorAll('#unitSeg button').forEach(x=>x.classList.remove('on'));
  this.classList.add('on'); meterUnit=this.dataset.u;
  v3UpdateStatus();
}));
safeOn('inSel', 'change',e=>{ userPickedIn = e.target.value!==''; switchInput(e.target.value); });

function freqForX(px){
  const W=cv.clientWidth;
  const lmin=Math.log(ISO[0]), lmax=Math.log(ISO[BANDS-1]);
  return Math.exp(lmin + Math.max(0,Math.min(1,px/W))*(lmax-lmin));
}
function applyZoom(xa,xb){
  let fa=freqForX(Math.min(xa,xb)), fb=freqForX(Math.max(xa,xb));
  if(fb/fa < 1.2) return;
  viewMin=Math.max(FMIN,fa); viewMax=Math.min(FMAX,fb);
  buildBands(curBpo);
  document.getElementById('zoomBtn').style.display='block';
}
function resetZoom(){
  viewMin=FMIN; viewMax=FMAX; buildBands(curBpo);
  document.getElementById('zoomBtn').style.display='none';
}
function eqRtaRangeX(f){
  const lo=ISO[0],hi=ISO[BANDS-1],W=cv.clientWidth;
  return Math.log(Math.max(lo,Math.min(hi,f))/lo)/Math.log(hi/lo)*W;
}
function eqRtaRangeFreq(px){
  const raw=freqForX(px);
  return GEQ.reduce((best,f)=>Math.abs(Math.log(f/raw))<Math.abs(Math.log(best/raw))?f:best,GEQ[0]);
}
function eqRangeWorkspaceOpen(){
  return !!((eqPanel&&eqPanel.classList.contains('open'))||(tfPanel&&tfPanel.classList.contains('open')));
}
function syncEqRangeDomHandles(){
  const hpf=document.getElementById('eqHpfHandle'),lpf=document.getElementById('eqLpfHandle');
  if(!hpf||!lpf)return;
  const visible=mode==='rta'&&eqRangeWorkspaceOpen();
  hpf.style.display=lpf.style.display=visible?'block':'none';
  if(!visible)return;
  const top=cv.offsetTop+(v5WorkspaceMode==='tf'?110:54);
  hpf.style.left=(cv.offsetLeft+eqRtaRangeX(eqMinFreq))+'px';
  lpf.style.left=(cv.offsetLeft+eqRtaRangeX(eqMaxFreq))+'px';
  hpf.style.top=lpf.style.top=top+'px';
  hpf.textContent='HPF · '+fLabel(eqMinFreq)+' Hz';
  lpf.textContent='LPF · '+fLabel(eqMaxFreq)+' Hz';
  hpf.setAttribute('aria-valuenow',String(eqMinFreq));lpf.setAttribute('aria-valuenow',String(eqMaxFreq));
}
function bindEqRangeDomHandle(id,side){
  const el=document.getElementById(id);if(!el)return;
  el.addEventListener('pointerdown',e=>{
    if(e.button!==undefined&&e.button!==0)return;
    eqRtaRangeDrag=side;el.classList.add('dragging');
    try{el.setPointerCapture(e.pointerId);}catch(_){}
    e.preventDefault();e.stopPropagation();
  });
  el.addEventListener('pointermove',e=>{
    if(eqRtaRangeDrag!==side)return;
    const f=eqRtaRangeFreq(e.clientX-cv.getBoundingClientRect().left);
    setEqCorrectionRange(side==='min'?f:eqMinFreq,side==='max'?f:eqMaxFreq,false);syncEqRangeDomHandles();
    e.preventDefault();e.stopPropagation();
  });
  const finish=e=>{
    if(eqRtaRangeDrag!==side)return;
    eqRtaRangeDrag=null;el.classList.remove('dragging');setEqCorrectionRange(eqMinFreq,eqMaxFreq,true);syncEqRangeDomHandles();
    e?.preventDefault();e?.stopPropagation();
  };
  el.addEventListener('pointerup',finish);el.addEventListener('pointercancel',finish);
}
bindEqRangeDomHandle('eqHpfHandle','min');bindEqRangeDomHandle('eqLpfHandle','max');
setInterval(syncEqRangeDomHandles,250);
cv.addEventListener('pointerdown',e=>{
  if(mode!=='rta') return;
  if(eqRangeWorkspaceOpen()){
    const px=e.clientX-cv.getBoundingClientRect().left;
    const dl=Math.abs(px-eqRtaRangeX(eqMinFreq)),dh=Math.abs(px-eqRtaRangeX(eqMaxFreq));
    if(Math.min(dl,dh)<=42){
      eqRtaRangeDrag=dl<=dh?'min':'max';
      try{cv.setPointerCapture(e.pointerId);}catch(_){}
      e.preventDefault();e.stopImmediatePropagation();return;
    }
  }
  dragging=true; dragX0=dragX1=e.offsetX;
  try{cv.setPointerCapture(e.pointerId);}catch(_){}
},{capture:true});
cv.addEventListener('pointermove',e=>{
  cursorX=e.offsetX;
  if(mode==='spec')cv.style.cursor='crosshair';
  if(eqRtaRangeDrag){const f=eqRtaRangeFreq(e.offsetX);setEqCorrectionRange(eqRtaRangeDrag==='min'?f:eqMinFreq,eqRtaRangeDrag==='max'?f:eqMaxFreq,false);cv.style.cursor='ew-resize';return;}
  if(dragging)dragX1=e.offsetX;
  if(eqRangeWorkspaceOpen()){const near=Math.min(Math.abs(e.offsetX-eqRtaRangeX(eqMinFreq)),Math.abs(e.offsetX-eqRtaRangeX(eqMaxFreq)))<=28;cv.style.cursor=near?'ew-resize':'crosshair';}
});
cv.addEventListener('pointerleave',()=>{ cursorX=null;if(!eqRtaRangeDrag)cv.style.cursor=''; });
cv.addEventListener('pointerup',e=>{
  if(eqRtaRangeDrag){eqRtaRangeDrag=null;setEqCorrectionRange(eqMinFreq,eqMaxFreq,true);return;}
  if(!dragging) return; dragging=false;
  if(Math.abs(dragX1-dragX0)>20) applyZoom(dragX0,dragX1);
});
cv.addEventListener('pointercancel',()=>{dragging=false;eqRtaRangeDrag=null;});
cv.addEventListener('dblclick',()=>{ if(running) resetZoom(); });
safeOn('zoomBtn', 'click',resetZoom);

function makeNoiseBuffer(type){
  const len=Math.floor(audioCtx.sampleRate*2);
  const buf=audioCtx.createBuffer(1,len,audioCtx.sampleRate);
  const d=buf.getChannelData(0);
  if(type==='white'){
    for(let i=0;i<len;i++) d[i]=Math.random()*2-1;
  } else {
    let b0=0,b1=0,b2=0,b3=0,b4=0,b5=0,b6=0;
    for(let i=0;i<len;i++){
      const w=Math.random()*2-1;
      b0=0.99886*b0+w*0.0555179; b1=0.99332*b1+w*0.0750759;
      b2=0.96900*b2+w*0.1538520; b3=0.86650*b3+w*0.3104856;
      b4=0.55000*b4+w*0.5329522; b5=-0.7616*b5-w*0.0168980;
      d[i]=(b0+b1+b2+b3+b4+b5+b6+w*0.5362)*0.11; b6=w*0.115926;
    }
  }
  return buf;
}
function genStop(){
  if(genGain){ try{genGain.gain.cancelScheduledValues(audioCtx.currentTime);
    genGain.gain.setTargetAtTime(0,audioCtx.currentTime,0.05);}catch(_){} }
  if(sweepTimer){ clearTimeout(sweepTimer); sweepTimer=null; }
  if(genSweepStartTimer){clearTimeout(genSweepStartTimer);genSweepStartTimer=null;}
  const g=genGain, s=genSrc, o=genOsc;
  setTimeout(()=>{
    try{ if(s) s.stop(); }catch(_){}
    try{ if(o) o.stop(); }catch(_){}
    try{ if(g) g.disconnect(); }catch(_){}
  },250);
  genSrc=null; genOsc=null; genGain=null; genOn=false;
  const btn=document.getElementById('genOnBtn'); if(btn){btn.classList.remove('on'); btn.textContent="▶ Start signal";}
  syncInlineGenBtns();
}
function scheduleSweepCycle(){
  if(!genOn || genType!=='sweep' || !genOsc) return;
  const t=audioCtx.currentTime;
  sweepStartT=t;
  try{
    genOsc.frequency.cancelScheduledValues(t);
    genOsc.frequency.setValueAtTime(genSweepLow, t);
    genOsc.frequency.exponentialRampToValueAtTime(genSweepHigh, t+genSweepDur);
  }catch(_){}
  if(!genSweepSingleShot)sweepTimer=setTimeout(scheduleSweepCycle, genSweepDur*1000);
}
function genStart(options={}){
  if(!running||!audioCtx){ alert("First turn on the microphone (so that the audio is active)."); return; }
  if(audioCtx.state==='suspended') audioCtx.resume();
  genStop();
  genGain=audioCtx.createGain(); genGain.gain.value=0;
  if(genType==='sine' || genType==='sweep'){
    genOsc=audioCtx.createOscillator(); genOsc.type='sine';
    genOsc.frequency.value = genType==='sine'? genHz : 20;
    genOsc.connect(genGain); genOsc.start();
  } else {
    genSrc=audioCtx.createBufferSource(); genSrc.buffer=makeNoiseBuffer(genType);
    genSrc.loop=true; genSrc.connect(genGain); genSrc.start();
  }
  genGain.connect(audioCtx.destination);
  const target=Math.pow(10,(Number.isFinite(options.levelDb)?options.levelDb:genDb)/20),now=audioCtx.currentTime;
  genFadeEndsAt=now+GEN_FADE_IN_SECONDS;
  genGain.gain.setValueAtTime(0,now);genGain.gain.linearRampToValueAtTime(target,genFadeEndsAt);
  genOn=true;
  if(genType==='sweep'){
    const wait=Math.max(GEN_FADE_IN_SECONDS*1000,Number(options.sweepDelayMs)||0);
    if(wait)genSweepStartTimer=setTimeout(()=>{genSweepStartTimer=null;scheduleSweepCycle();},wait);else scheduleSweepCycle();
  }
  if(typeof refreshReferenceRouting==='function')refreshReferenceRouting(!!options.preserveTfSync);
  if(options.autoSync!==false&&typeof scheduleLoopbackAutoSync==='function')scheduleLoopbackAutoSync();
  syncInlineGenBtns();
  const btn=document.getElementById('genOnBtn'); if(btn){btn.classList.add('on'); btn.textContent="⏹ Stop signal";}
}

function cancelManagedSourceRun(stopGenerator=false){
  if(managedSourceStartTimer){clearTimeout(managedSourceStartTimer);managedSourceStartTimer=null;}
  if(managedSourceRestoreTimer){clearTimeout(managedSourceRestoreTimer);managedSourceRestoreTimer=null;}
  if(managedSweepRestore){managedSweepRestore();managedSweepRestore=null;}
  genSweepSingleShot=false;
  if(stopGenerator&&genOn)genStop();
}

function syncInlineGenBtns(){
  ['eqGenToggleBtn', 'areaGenToggleBtn', 'tlsGenToggle'].forEach(id=>{
    const b = document.getElementById(id);
    if(b){
      const rail=id==='tlsGenToggle';
      b.classList.toggle('on', rail?genOn:(genOn && genType==='pink'));
      b.textContent = rail?(genOn?"■ Stop signal":"▶ Start signal"):((genOn && genType==='pink') ? "⏹ Stop noise" : "▶ Pink noise");
    }
  });
}

function genApplyLevel(){
  if(genGain){const now=audioCtx.currentTime,target=Math.pow(10,genDb/20);if(now<genFadeEndsAt){const current=genGain.gain.value;genGain.gain.cancelScheduledValues(now);genGain.gain.setValueAtTime(current,now);genGain.gain.linearRampToValueAtTime(target,genFadeEndsAt);}else genGain.gain.setTargetAtTime(target,now,0.1);}
}

const genPanel=document.getElementById('genPanel');
const v53Stage=document.getElementById('stage');
if(genPanel&&v53Stage)v53Stage.appendChild(genPanel);
safeOn('genBtn', 'click',function(){
  const open=genPanel.classList.toggle('open');
  this.classList.toggle('on',open);
  v53SetGeneratorDock(open);
});
function v53SetGeneratorDock(open){
  if(innerWidth>=1000&&document.getElementById('bottomSignalType')){genPanel.classList.remove('open');document.getElementById('stage')?.classList.remove('v53-gen-open');if(open)document.getElementById('bottomSignalType').focus();return;}

  const stage=document.getElementById('stage');
  const quick=document.getElementById('v52GenBtn');
  const header=document.getElementById('v5GenAction');
  if(!stage||!genPanel)return;
  genPanel.classList.toggle('open',!!open);
  stage.classList.toggle('v53-gen-open',!!open);
  if(quick)quick.classList.toggle('on',!!open);
  if(header)header.classList.toggle('on',!!open);
  const legacy=document.getElementById('genBtn');if(legacy)legacy.classList.toggle('on',!!open);
  if(open){
    if(typeof v52SetIo==='function'&&v52IoOpen)v52SetIo(false);
    requestAnimationFrame(()=>stage.style.setProperty('--v53-gen-h',Math.ceil(genPanel.getBoundingClientRect().height)+'px'));
  }else{
    stage.style.removeProperty('--v53-gen-h');
    const label=document.getElementById('uiDrawerLabel');
    if(document.body.classList.contains('ui-workspace-drawer')&&(!label||label.textContent.trim()==='GENERATOR')){
      document.body.classList.remove('ui-workspace-drawer');
      document.getElementById('uiWorkspaceBackdrop')?.classList.remove('open');
    }
  }
  setTimeout(()=>{resize();},0);
}

document.querySelectorAll('#genType button').forEach(b=>b.addEventListener('click',function(){
  document.querySelectorAll('#genType button').forEach(x=>x.classList.remove('on'));
  this.classList.add('on'); genType=this.dataset.t;
  document.getElementById('genFreqWrap').style.display = genType==='sine'?'flex':'none';
  document.getElementById('genSweepWrap').style.display = genType==='sweep'?'flex':'none';
  if(genOn) genStart();
}));
safeOn('genSweep', 'input',e=>{
  genSweepDur=parseFloat(e.target.value);
  document.getElementById('genSweepVal').textContent=genSweepDur.toFixed(1)+"s";
});
safeOn('genLvl', 'input',e=>{
  genDb=parseFloat(e.target.value);
  const el=document.getElementById('genLvlVal'); el.textContent=genDb+'dB';
  el.style.color = genDb>=-16 ? 'var(--hot)' : (genDb>=-24?'var(--warn)':'var(--accent)');
  genApplyLevel();
});
function applyGenHz(hz, from){
  hz=Math.max(20,Math.min(20000, hz||0));
  genHz=hz;
  const slider=document.getElementById('genFreq'), num=document.getElementById('genFreqNum');
  if(from!=='slider') slider.value=Math.min(20000,hz);
  if(from!=='num') num.value=Math.round(hz);
  document.getElementById('genFreqVal').textContent=(genHz>=1000?(genHz/1000).toFixed(genHz%1000?2:1)+'k':genHz)+'Hz';
  if(genOsc) genOsc.frequency.setTargetAtTime(genHz,audioCtx.currentTime,0.02);
}
safeOn('genFreq', 'input',e=>applyGenHz(parseFloat(e.target.value),'slider'));
safeOn('genFreqNum', 'input',e=>applyGenHz(parseFloat(e.target.value),'num'));
safeOn('genOnBtn', 'click',()=>{ genOn?genStop():genStart(); });
safeOn('tlsGenToggle', 'click',()=>{ genOn?genStop():genStart(); });

['eqGenToggleBtn', 'areaGenToggleBtn'].forEach(id=>{
  const el = document.getElementById(id);
  if(el){
    el.addEventListener('click', function(){
      if(genOn && genType === 'pink'){
        genStop();
      } else {
        genType = 'pink';
        setGenTypeUI('pink');
        genStart();
      }
    });
  }
});

function setTarget(mode){
  targetMode=mode;
  prefSet('rta_target', mode);
  document.querySelectorAll('.tgtSeg button').forEach(b=>b.classList.toggle('on', b.dataset.t===mode));
  if(eqPositions.length) computeAndShow(true);
  if(areas.length) suggestAreaEQ();
  if(typeof tfFrames!=='undefined' && tfFrames) tfCompute();
}
document.querySelectorAll('.tgtSeg button').forEach(b=>b.addEventListener('click',function(){ setTarget(this.dataset.t); }));
function setCutOnly(v){
  cutOnly=v;
  document.querySelectorAll('#cutOnlySeg button, #areaCutSeg button, #geqCutMode button').forEach(b=>b.classList.toggle('on', (b.dataset.co==='1')===v));
  if(eqPositions.length) computeAndShow(true);
  if(areas.length) suggestAreaEQ();
  if(typeof tfFrames!=='undefined' && tfFrames) tfCompute();
}
function setEqCorrectionRange(minFreq,maxFreq,recompute=true){
  const values=GEQ.slice();
  let lo=Number(minFreq),hi=Number(maxFreq);
  if(!Number.isFinite(lo))lo=eqMinFreq;
  if(!Number.isFinite(hi))hi=eqMaxFreq;
  lo=values.reduce((best,f)=>Math.abs(f-lo)<Math.abs(best-lo)?f:best,values[0]);
  hi=values.reduce((best,f)=>Math.abs(f-hi)<Math.abs(best-hi)?f:best,values[values.length-1]);
  if(lo>=hi){
    const li=values.indexOf(lo);hi=values[Math.min(values.length-1,li+1)];
    if(lo>=hi)lo=values[Math.max(0,values.indexOf(hi)-1)];
  }
  eqMinFreq=lo;eqMaxFreq=hi;
  ['eqRangeMin','eqDockRangeMin'].forEach(id=>{const el=document.getElementById(id);if(el)el.value=String(lo);});
  ['eqRangeMax','eqDockRangeMax'].forEach(id=>{const el=document.getElementById(id);if(el)el.value=String(hi);});
  const label=document.getElementById('eqRangeLabel');if(label)label.textContent=fLabel(lo)+'Hz – '+fLabel(hi)+'Hz';
  prefSet('rta_eq_min',lo);prefSet('rta_eq_max',hi);
  if(recompute){
    if(eqPositions.length)computeAndShow(true);
    if(areas.length)suggestAreaEQ();
    if(tfFrames)tfCompute();
  }
}
safeOn('eqRangeMin','change',e=>setEqCorrectionRange(e.target.value,eqMaxFreq));
safeOn('eqRangeMax','change',e=>setEqCorrectionRange(eqMinFreq,e.target.value));
safeOn('eqDockRangeMin','change',e=>setEqCorrectionRange(e.target.value,eqMaxFreq));
safeOn('eqDockRangeMax','change',e=>setEqCorrectionRange(eqMinFreq,e.target.value));
document.querySelectorAll('#cutOnlySeg button, #areaCutSeg button, #geqCutMode button').forEach(b=>b.addEventListener('click',function(event){
  if(this.closest('#geqCutMode')){
    event.preventDefault();
    event.stopPropagation();
  }
  setCutOnly(this.dataset.co==='1');
}));

document.querySelectorAll('.tab').forEach(t=>t.addEventListener('click',function(){
  document.querySelectorAll('.tab').forEach(x=>x.classList.remove('on'));
  this.classList.add('on');
  const p=this.dataset.p;
  document.querySelectorAll('.tabpage').forEach(pg=>pg.classList.toggle('active', pg.dataset.page===p));
}));

const eqPanel=document.getElementById('eqPanel');
const savePanel=document.getElementById('savePanel');
let tfPanel=document.getElementById('tfPanel');
safeOn('eqClose', 'click',closeModals);
safeOn('eqBtn', 'click',()=>{ showModal(eqPanel); updateEqUI(); });
safeOn('tfBtn', 'click',()=>{ showModal(tfPanel); if(typeof tfResult!=='undefined' && tfResult) renderTFList(); });
safeOn('measBtn','click',function(){
  const r=document.getElementById('measRow'); if(!r) return;
  const show = r.style.display==='none';
  r.style.display = show?'flex':'none';
  this.classList.toggle('on',show);
});

document.querySelectorAll('.respModeSeg button').forEach(b=>b.addEventListener('click',function(){
  if(this.dataset.rm==='dual'){ showModal(tfPanel); if(typeof tfResult!=='undefined' && tfResult) renderTFList(); }
  else { showModal(eqPanel); updateEqUI(); }
}));
document.querySelectorAll('#eqModeSwitchA button').forEach(b=>b.addEventListener('click',function(){
  if(this.dataset.go==='area'){ openAreas(); }
}));

safeOn('eqMeasBtn', 'click',()=>pickSource(measurePosition,5000));
function setEqMode(m){
  eqMode=m;
  document.querySelectorAll('#eqModeSeg button, #areaModeSeg button').forEach(b=>b.classList.toggle('on', b.dataset.m===m));
  if(lastEqCorr) renderEqResult();
  if(areas.length) suggestAreaEQ();
}
document.querySelectorAll('#eqModeSeg button, #areaModeSeg button').forEach(b=>b.addEventListener('click',function(){ setEqMode(this.dataset.m); }));
document.querySelectorAll('#tfModeSeg button').forEach(b=>b.addEventListener('click',function(){
  document.querySelectorAll('#tfModeSeg button').forEach(x=>x.classList.remove('on'));
  this.classList.add('on'); tfMode=this.dataset.m; if(tfResult) renderTFList();
}));
safeOn('eqResetBtn', 'click',()=>{ eqPositions=[]; eqMarks=null;
  { const cr=document.getElementById('combResult'); if(cr){ cr.style.display='none'; cr.innerHTML=''; } } document.getElementById('eqList').innerHTML=''; document.getElementById('eqPosList').innerHTML=''; updateEqUI(); });
safeOn('combBtn', 'click',()=>runCombCheck('combResult'));

function updateEqUI(){
  const meas = measState==='measuring';
  document.getElementById('eqSub').textContent = meas ? "Measuring… hold steady" : ("Measured positions: "+eqPositions.length);
  document.getElementById('eqMeasBtn').textContent = meas ? "Measuring…" : (eqPositions.length?"Measure another location":"Measure position (5s)");
  document.getElementById('eqMeasBtn').style.opacity = meas?0.5:1;
}

function targetDb(f){
  if(targetMode==='house') return Math.max(-5,Math.min(6, -1.0*Math.log2(f/250)));
  return 0;
}

function clampCorrBand(f, raw){
  const maxBoost = cutOnly ? 0 : (f>500?1.5:3);
  const maxCut   = f<160?-6:-4;
  return Math.max(maxCut, Math.min(maxBoost, raw));
}
function eqOffset(resp, rel){
  const values=[];
  for(let k=0;k<GEQ.length;k++) if(rel[k]&&GEQ[k]>=200&&GEQ[k]<=4000) values.push(resp[k]-targetDb(GEQ[k]));
  if(!values.length)return 0;
  values.sort((a,b)=>a-b);
  const mid=values.length>>1;
  return values.length%2?values[mid]:(values[mid-1]+values[mid])/2;
}
function smoothEqResponse(resp){
  let out=resp.slice();
  for(let pass=0;pass<2;pass++) out=out.map((v,k)=>{
    if(k===0||k===out.length-1)return v;
    return out[k-1]*.25+v*.5+out[k+1]*.25;
  });
  return out;
}
function buildCorr(resp, rel){
  const shaped=smoothEqResponse(resp);
  const off=eqOffset(shaped, rel);
  return GEQ.map((f,k)=>{
    if(!rel[k])return null;
    let raw=-(shaped[k]-targetDb(f)-off)*.75;
    if(Math.abs(raw)<.75)raw=0;
    return clampCorrBand(f,raw);
  });
}

function relByLevel(resp){
  const mid=resp.filter((v,k)=>GEQ[k]>=125&&GEQ[k]<=8000&&Number.isFinite(v));
  const sorted=mid.slice().sort((a,b)=>a-b);
  const reference=sorted.length?sorted[Math.floor(sorted.length/2)]:Math.max(...resp);
  return GEQ.map((f,k)=> Number.isFinite(resp[k])&&resp[k]>reference-35&&f>=eqMinFreq&&f<=eqMaxFreq);
}

function corrGridHtml(corr, rel){
  let html='<div class="tfGrid">';
  let shown=0;
  for(let k=0;k<GEQ.length;k++){
    const f=GEQ[k], fStr=f>=1000?(f/1000)+'k':f+'Hz', v=corr[k];
    const hide = v==null || (rel && !rel[k]) || Math.abs(v)<0.5;
    if(hide) continue;
    shown++;
    const cls=v<0?'cut':(v>0?'boost':''), sign=v>0?'+':'';
    html+=`<div class="tfItem ${cls}"><span class="f">${fStr}</span><span class="g">${sign}${v.toFixed(1)} dB</span></div>`;
  }
  if(!shown)html+="<div class=\"tfItem off\"><span class=\"f\">No significant correction</span><span class=\"g\">Balanced</span></div>";
  return html+'</div>';
}
function corrParamHtml(corr){
  const list=paramFromCorr(corr);
  if(!list.length) return "<div class=\"sub\">balanced 👌</div>";
  return "<div class=\"sub\" style=\"margin-bottom:6px\">Optimized solution · "+list.length+"/6 Bell filters</div>"+list.map(s=>{
    const f=s.f>=1000?(s.f/1000).toFixed(2)+'kHz':Math.round(s.f)+'Hz';
    const g=(s.gain>0?'+':'')+s.gain.toFixed(1)+'dB';
    return '<div class="eqRow '+s.type+'"><span class="f">'+f+'</span><span class="g">'+g+'</span><span class="q">Q '+s.q.toFixed(1)+'</span></div>';
  }).join('');
}
function showGeqDock(title,expanded){
  const dock=document.getElementById('geqDock'); if(!dock) return;
  const wasVisible=getComputedStyle(dock).display!=='none';
  const keepExpanded=expanded===true||(expanded==null&&wasVisible&&!dock.classList.contains('collapsed'));
  const t=document.getElementById('geqDockTitle'); if(t&&title) t.textContent=title;
  if(!keepExpanded){eqCorrectionVisible=false;dock.style.display='none';dock.classList.add('collapsed');syncGeqBtn();return;}
  eqCorrectionVisible=true;
  dock.style.display='block';dock.classList.remove('collapsed');
  const toggle=document.getElementById('geqDockToggle');if(toggle)toggle.textContent=keepExpanded?"Hide details":"Show details";
  syncGeqBtn();
}
function latestEqWorkspace(){
  if(eqCurveData&&eqCurveData.freqs&&eqCurveData.corr)return {data:eqCurveData,title:document.getElementById('geqDockTitle')?.textContent||"EQ correction"};
  if(tfResult&&tfResult.corr)return {data:{freqs:GEQ.slice(),corr:tfResult.corr.slice()},title:"Two-channel EQ correction"};
  if(lastEqCorr)return {data:{freqs:GEQ.slice(),corr:lastEqCorr.slice()},title:"Single-channel EQ correction"};
  return null;
}
function openLatestEqWorkspace(){
  const latest=latestEqWorkspace();
  if(!latest){v3Toast("No EQ result yet — take a measurement first");return false;}
  eqCurveData={freqs:latest.data.freqs.slice(),corr:latest.data.corr.slice()};
  showGeqDock(latest.title,true);
  const dock=document.getElementById('geqDock');if(dock){dock.style.display='block';dock.classList.remove('collapsed');}
  requestAnimationFrame(()=>requestAnimationFrame(()=>{
    const canvas=document.getElementById('eqCurveCanvas');if(canvas)drawGEQ(canvas,eqCurveData.freqs,eqCurveData.corr);
    syncGeqBtn();
  }));
  return true;
}
window.openLatestEqWorkspaceFromRail=function(event){
  if(event){event.preventDefault();event.stopPropagation();}
  const dock=document.getElementById('geqDock');
  if(eqCorrectionVisible&&dock&&getComputedStyle(dock).display!=='none'){
    hideGeqDock();v3Toast("The EQ display has been hidden");return false;
  }
  openLatestEqWorkspace();
  return false;
};
function hideGeqDock(){ eqCorrectionVisible=false;const d=document.getElementById('geqDock'); if(d) d.style.display='none'; syncGeqBtn(); }
function syncGeqBtn(){
  const legacy=document.getElementById('geqShowBtn'),rail=document.getElementById('v5EqWorkspace'),d=document.getElementById('geqDock');
  const visible=!!(eqCorrectionVisible&&d&&getComputedStyle(d).display!=='none');
  if(legacy)legacy.classList.toggle('on',visible);
  if(rail){rail.classList.toggle('on',visible);rail.textContent=visible?"EQ · Hide corrections":"EQ · Corrections";rail.setAttribute('aria-pressed',visible?'true':'false');}
}
safeOn('geqShowBtn', 'click',function(){
  const d=document.getElementById('geqDock');
  if(eqCorrectionVisible&&d&&getComputedStyle(d).display!=='none') hideGeqDock();
  else openLatestEqWorkspace();
});
safeOn('geqDockToggle', 'click',function(){
  const d=document.getElementById('geqDock');
  if(!d)return;hideGeqDock();v3Toast("EQ workspace closed. Reopen it from SPL / EQ.");
});
function drawGEQ(c, freqs, corr){
  if(c && c.parentElement && c.parentElement.classList.contains('collapsed')) return;
  c._geqData={freqs,corr};
  if(c.id==='eqCurveCanvas'&&!c._geqHoverReady){
    c._geqHoverReady=true;c._geqHover=-1;
    const rangeFromPointer=e=>{
      const data=c._geqData;if(!data)return null;
      const rect=c.getBoundingClientRect(),left=36,right=14,W=rect.width;
      const fMin=Math.max(20,data.freqs[0]),fMax=data.freqs[data.freqs.length-1];
      const ratio=Math.max(0,Math.min(1,(e.clientX-rect.left-left)/Math.max(1,W-left-right)));
      const raw=fMin*Math.pow(fMax/fMin,ratio);
      return GEQ.reduce((best,f)=>Math.abs(Math.log(f/raw))<Math.abs(Math.log(best/raw))?f:best,GEQ[0]);
    };
    c.addEventListener('pointerdown',e=>{
      const data=c._geqData;if(!data)return;
      const rect=c.getBoundingClientRect(),left=36,right=14,W=rect.width,fMin=Math.max(20,data.freqs[0]),fMax=data.freqs[data.freqs.length-1];
      const fx=f=>left+(Math.log(f/fMin)/Math.log(fMax/fMin))*Math.max(1,W-left-right);
      const mx=e.clientX-rect.left,dl=Math.abs(mx-fx(eqMinFreq)),dh=Math.abs(mx-fx(eqMaxFreq));
      if(Math.min(dl,dh)<=24){c._eqRangeDrag=dl<=dh?'min':'max';c.setPointerCapture?.(e.pointerId);e.preventDefault();}
    });
    c.addEventListener('pointermove',e=>{
      const data=c._geqData;if(!data)return;
      if(c._eqRangeDrag){const f=rangeFromPointer(e);if(f!=null)setEqCorrectionRange(c._eqRangeDrag==='min'?f:eqMinFreq,c._eqRangeDrag==='max'?f:eqMaxFreq);return;}
      const rect=c.getBoundingClientRect(),mx=e.clientX-rect.left,my=e.clientY-rect.top;
      const W=rect.width,H=132,left=36,right=14,top=17,bot=H-25,mid=(top+bot)/2,range=9;
      const fMin=Math.max(20,data.freqs[0]),fMax=data.freqs[data.freqs.length-1],plotW=Math.max(1,W-left-right),plotH=bot-top;
      const fx=f=>left+(Math.log(f/fMin)/Math.log(fMax/fMin))*plotW;
      const fy=db=>mid-Math.max(-range,Math.min(range,db))*(plotH/2/range);
      let nearest=-1,best=Infinity;
      data.freqs.forEach((f,k)=>{const v=data.corr[k];if(v==null||!Number.isFinite(v))return;const d=Math.hypot(mx-fx(f),my-fy(v));if(d<best){best=d;nearest=k;}});
      const next=best<=18?nearest:-1;if(next!==c._geqHover){c._geqHover=next;drawGEQ(c,data.freqs,data.corr);}
    });
    const endRangeDrag=()=>{c._eqRangeDrag=null;};
    c.addEventListener('pointerup',endRangeDrag);c.addEventListener('pointercancel',endRangeDrag);
    c.addEventListener('pointerleave',()=>{if(c._eqRangeDrag)return;const data=c._geqData;if(c._geqHover!==-1&&data){c._geqHover=-1;drawGEQ(c,data.freqs,data.corr);}});
  }
  if(c && c.id==='eqCurveCanvas'){
    const values=document.getElementById('geqValues');
    if(values){
      const actionable=[];
      for(let k=0;k<freqs.length;k++){
        const v=corr[k];if(v==null||!Number.isFinite(v)||Math.abs(v)<0.5)continue;
        const f=freqs[k]>=1000?((freqs[k]/1000)%1?(freqs[k]/1000).toFixed(2):(freqs[k]/1000).toFixed(0))+'kHz':(freqs[k]%1?freqs[k].toFixed(1):Math.round(freqs[k]))+'Hz';
        actionable.push({f,v,cls:v<0?'cut':'boost'});
      }
      actionable.sort((a,b)=>Math.abs(b.v)-Math.abs(a.v));
      const card=a=>'<div class="eqAction '+a.cls+'"><span class="freq">'+a.f+'</span><span class="hint">'+(a.v<0?"Cut":"Boost")+'</span><b class="gain">'+(a.v>0?'+':'')+a.v.toFixed(1)+' dB</b></div>';
      if(!actionable.length) values.innerHTML="<span class=\"geqValue neutral\">No significant correction — the response is balanced</span>";
      else{
        const primary=actionable.slice(0,6), extra=actionable.slice(6);
        values.innerHTML="<div class=\"eqActionHead\"><strong>Recommended adjustments</strong><span>"+actionable.length+" significant bands · ordered by priority</span></div><div class=\"eqActionGrid\">"+primary.map(card).join('')+'</div>'+(extra.length?"<details class=\"eqActionMore\"><summary>Show more "+extra.length+" minor corrections</summary><div class=\"eqActionGrid\">"+extra.map(card).join('')+'</div></details>':'');
      }
    }
  }
  const x=c.getContext('2d');
  const dpr=Math.min(window.devicePixelRatio||1,2);
  const CW=c.clientWidth||360, H=132;
  c.width=Math.round(CW*dpr); c.height=Math.round(H*dpr);
  x.setTransform(dpr,0,0,dpr,0,0);
  const W=CW;
  x.clearRect(0,0,W,H);
  const left=36,right=14,top=17,bot=H-25,mid=(top+bot)/2,range=9;
  const plotW=Math.max(1,W-left-right),plotH=bot-top;
  const fMin=Math.max(20,freqs[0]),fMax=freqs[freqs.length-1];
  const fx=f=>left+(Math.log(f/fMin)/Math.log(fMax/fMin))*plotW;
  const fy=db=>mid-Math.max(-range,Math.min(range,db))*(plotH/2/range);

  x.fillStyle=sunMode ? '#ffffff' : '#09131b';
  x.fillRect(0,0,W,H);
  const rangeLo=fx(Math.max(fMin,eqMinFreq)),rangeHi=fx(Math.min(fMax,eqMaxFreq));
  x.fillStyle=sunMode?'rgba(100,116,139,.13)':'rgba(2,8,14,.52)';
  if(rangeLo>left)x.fillRect(left,top,rangeLo-left,plotH);
  if(rangeHi<W-right)x.fillRect(rangeHi,top,W-right-rangeHi,plotH);
  x.font="9px Arial";x.textAlign='right';
  [-6,0,6].forEach(db=>{const yy=fy(db);x.strokeStyle=db===0?(sunMode?'rgba(15,23,42,.38)':'rgba(132,172,205,.55)'):(sunMode?'rgba(15,23,42,.10)':'rgba(132,172,205,.14)');x.setLineDash(db===0?[]:[3,4]);x.beginPath();x.moveTo(left,yy);x.lineTo(W-right,yy);x.stroke();x.fillStyle=sunMode?'#64748b':'#8093a3';x.fillText((db>0?'+':'')+db+' dB',left-5,yy+3);});
  x.setLineDash([]);
  [31.5,63,125,250,500,1000,2000,4000,8000,16000].filter(f=>f>=fMin&&f<=fMax).forEach(f=>{const xx=fx(f);x.strokeStyle=sunMode?'rgba(15,23,42,.08)':'rgba(132,172,205,.10)';x.beginPath();x.moveTo(xx,top);x.lineTo(xx,bot);x.stroke();x.textAlign='center';x.fillStyle=sunMode?'#64748b':'#8093a3';x.fillText(f>=1000?(f/1000)+'k':String(f),xx,H-8);});

  const points=[];for(let k=0;k<freqs.length;k++){const v=corr[k];if(v!=null&&Number.isFinite(v))points.push({x:fx(freqs[k]),y:fy(v),v,k});}
  if(points.length){
    const grad=x.createLinearGradient(0,top,0,bot);grad.addColorStop(0,'rgba(80,230,140,.18)');grad.addColorStop(.5,'rgba(62,166,255,.04)');grad.addColorStop(1,'rgba(255,90,120,.20)');
    x.beginPath();x.moveTo(points[0].x,mid);points.forEach(p=>x.lineTo(p.x,p.y));x.lineTo(points[points.length-1].x,mid);x.closePath();x.fillStyle=grad;x.fill();
    x.beginPath();points.forEach((p,i)=>i?x.lineTo(p.x,p.y):x.moveTo(p.x,p.y));x.strokeStyle=sunMode?'#087cc1':'#55b9f3';x.lineWidth=2.2;x.lineJoin='round';x.lineCap='round';x.stroke();
    points.forEach(p=>{x.beginPath();x.arc(p.x,p.y,2.5,0,Math.PI*2);x.fillStyle=p.v>.4?'#00f590':p.v<-.4?'#ff5a78':'#9fb0c2';x.fill();});
    if(c.id==='eqCurveCanvas'&&c._geqHover>=0){
      const p=points.find(point=>point.k===c._geqHover);
      if(p){
        const f=freqs[p.k],fLabel=f>=1000?((f/1000)%1?(f/1000).toFixed(2):(f/1000).toFixed(0))+' kHz':(f%1?f.toFixed(1):Math.round(f))+' Hz';
        const value=(p.v>0?'+':'')+p.v.toFixed(1)+' dB',action=p.v<-.05?"Cut":p.v>.05?"Boost":"No change";
        x.beginPath();x.arc(p.x,p.y,5,0,Math.PI*2);x.fillStyle=p.v<-.05?'#ff5a78':p.v>.05?'#00f590':'#d5dee6';x.fill();x.strokeStyle='#fff';x.lineWidth=1.5;x.stroke();
        x.font="700 10px Arial";const label=fLabel+'  ·  '+value+'  ·  '+action,tw=x.measureText(label).width+18,th=25;
        let tx=Math.max(4,Math.min(W-tw-4,p.x-tw/2)),ty=p.y-th-10;if(ty<3)ty=p.y+10;
        x.fillStyle=sunMode?'rgba(255,255,255,.97)':'rgba(5,14,21,.96)';x.fillRect(tx,ty,tw,th);
        x.strokeStyle=p.v<-.05?'#ff5a78':p.v>.05?'#00f590':'#8292a0';x.lineWidth=1;x.strokeRect(tx+.5,ty+.5,tw-1,th-1);
        x.fillStyle=sunMode?'#0f172a':'#eef5fa';x.textAlign='center';x.fillText(label,tx+tw/2,ty+16);
      }
    }
  }
  if(c.id==='eqCurveCanvas'){
    const handle=(xx,label,side,color)=>{
      x.save();x.strokeStyle=color;x.lineWidth=3;x.setLineDash([]);x.beginPath();x.moveTo(xx,top);x.lineTo(xx,bot);x.stroke();
      x.font="800 10px Arial";const bw=Math.max(62,x.measureText(label).width+12),bh=18,bx=side==='min'?xx:xx-bw;
      x.fillStyle=color;x.fillRect(bx,top,bw,bh);x.fillStyle='#06111a';x.textAlign='center';x.fillText(label,bx+bw/2,top+12);
      x.beginPath();x.moveTo(xx,top+bh);x.lineTo(xx+(side==='min'?11:-11),top+bh);x.lineTo(xx,top+bh+11);x.closePath();x.fillStyle=color;x.fill();x.restore();
    };
    handle(rangeLo,'HPF '+fLabel(eqMinFreq)+'Hz','min','#35d0ff');
    handle(rangeHi,'LPF '+fLabel(eqMaxFreq)+'Hz','max','#ffb020');
  }
  let worst=null;
  for(let k=0;k<freqs.length;k++){ const v=corr[k]; if(v==null) continue; if(!worst||Math.abs(v)>Math.abs(worst.v)) worst={v,k}; }
  if(worst && Math.abs(worst.v)>=0.5){
    const f=freqs[worst.k];
    x.textAlign='right';x.font="600 9px Arial";x.fillStyle=worst.v>0?'#50c878':'#ff6b83';
    x.fillText("Maximum correction: "+(f>=1000?(f/1000).toFixed(1)+'k':Math.round(f))+'Hz  '+(worst.v>0?'+':'')+worst.v.toFixed(1)+'dB',W-right,11);
  }
}
function micCalAt(f){
  if(!micCal||!micCal.f.length) return 0;
  const F=micCal.f, G=micCal.g;
  if(f<=F[0]) return G[0]; if(f>=F[F.length-1]) return G[G.length-1];
  let i=1; while(i<F.length && F[i]<f) i++;
  const t=(Math.log(f)-Math.log(F[i-1]))/(Math.log(F[i])-Math.log(F[i-1]));
  return G[i-1]+(G[i]-G[i-1])*t;
}
function loadCalStore(){
  try{
    const raw=localStorage.getItem(CAL_KEY);
    if(raw){ const o=JSON.parse(raw); micCalList=o.list||[]; activeCalId=o.active||null; }
  }catch(_){ micCalList=[]; activeCalId=null; }
  deriveActiveCal();
}
function saveCalStore(){
  try{ localStorage.setItem(CAL_KEY, JSON.stringify({list:micCalList, active:activeCalId})); }catch(_){}
}
function deriveActiveCal(){
  const c=micCalList.find(x=>x.id===activeCalId);
  micCal = c ? {f:c.f, g:c.g} : null;
  const nm = c ? ("Active calibration: "+c.name) : "Active calibration: none";
  const el=document.getElementById('eqCalName'); if(el) el.textContent=nm;
}

function renderCalList(){
  const box=document.getElementById('calList');
  let html='<div class="calRow'+(activeCalId===null?' on':'')+"\" data-id=\"\"><span class=\"nm\">no calibration</span></div>";
  html+=micCalList.map(c=>'<div class="calRow'+(c.id===activeCalId?' on':'')+'" data-id="'+c.id+'">'+
    '<span class="nm" title="'+escapeHtml(c.name)+'">'+escapeHtml(c.name)+'</span><span class="sub">'+c.f.length+" points</span><span class=\"del\" data-del=\""+c.id+"\" title=\"delete\">🗑</span></div>").join('');
  box.innerHTML=html;
  box.querySelectorAll('.calRow').forEach(row=>row.addEventListener('click',e=>{
    if(e.target.dataset.del!==undefined) return;
    activeCalId = row.dataset.id || null;
    deriveActiveCal(); saveCalStore(); renderCalList();
    if(eqPositions.length) computeAndShow();
  }));
  box.querySelectorAll('.del').forEach(d=>d.addEventListener('click',e=>{
    e.stopPropagation();
    const id=d.dataset.del;
    const c=micCalList.find(x=>x.id===id);
    if(!confirm("Delete calibration \""+(c?c.name:'')+'"?')) return;
    micCalList=micCalList.filter(c=>c.id!==id);
    if(activeCalId===id) activeCalId=null;
    deriveActiveCal(); saveCalStore(); renderCalList();
  }));
}

function parseCalText(text, fname){
  text=String(text||'').replace(/^\uFEFF/,'');
  const F=[],G=[];
  const lineRe=/^([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)[\s,;]+([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/;
  text.split(/\r?\n/).forEach(line=>{
    const m=line.trim().match(lineRe);
    if(m){ const f=parseFloat(m[1]), g=parseFloat(m[2]);
      if(isFinite(f)&&isFinite(g)&&f>0&&f<200000) { F.push(f); G.push(g); } }
  });
  if(F.length>1){
    const pts=F.map((f,i)=>[f,G[i]]).sort((a,b)=>a[0]-b[0]);
    const F2=[],G2=[];
    for(const [f,g] of pts){
      if(F2.length && Math.abs(f-F2[F2.length-1])<1e-9){ G2[G2.length-1]=(G2[G2.length-1]+g)/2; continue; }
      F2.push(f); G2.push(g);
    }
    const id='c'+Date.now();
    micCalList.push({id, name:(fname||"Calibration").replace(/\.[^.]+$/,''), f:F2, g:G2});
    activeCalId=id; deriveActiveCal(); saveCalStore(); renderCalList();
    if(eqPositions.length) computeAndShow();
    return true;
  }
  return false;
}
async function addCalFromFile(file){
  try{
    let text=null;
    if(file.text){ text=await file.text(); }
    if(text==null){ text=await new Promise((res,rej)=>{ const r=new FileReader();
      r.onload=()=>res(r.result); r.onerror=()=>rej(r.error); r.readAsText(file); }); }
    if(!parseCalText(text, file.name)){
      alert("I did not detect calibration data in the file.\nThe expected format: each line = frequency [space/tab/comma] dB. For example: 1000 -1.5");
    }
  }catch(err){
    alert("I could not read the file.\nIf it's in iCloud — download it locally first, and try a file with the extension .txt / .cal / .frd.");
  }
}
const calPanel=document.getElementById('calPanel');
safeOn('calBtn', 'click',()=>{ renderCalList(); showModal(calPanel); });
safeOn('calClose', 'click',closeModals);
safeOn('calAdd', 'change',e=>{ if(e.target.files[0]) addCalFromFile(e.target.files[0]); e.target.value=''; });
safeOn('calPasteBtn', 'click',()=>{
  const t=document.getElementById('calPaste').value;
  if(!t.trim()){ alert("Paste the contents of the file first."); return; }
  if(parseCalText(t,"Pasted calibration")) document.getElementById('calPaste').value='';
  else alert("I did not recognize any data. Each line should be: Frequency [space/tab] dB.");
});
calPanel.addEventListener('dragover',e=>{ e.preventDefault(); calPanel.style.borderColor='var(--accent)'; });
calPanel.addEventListener('dragleave',()=>{ calPanel.style.borderColor=''; });
calPanel.addEventListener('drop',e=>{ e.preventDefault(); calPanel.style.borderColor='';
  const f=e.dataTransfer.files[0]; if(f) addCalFromFile(f); });
safeOn('calResetBtn', 'click',()=>{
  if(!micCalList.length){ return; }
  if(!confirm("Reset and delete all calibration files?")) return;
  micCalList=[]; activeCalId=null; deriveActiveCal(); saveCalStore(); renderCalList();
});

var alignOn=false;
const modalBg=document.getElementById('modalBg');
const guidePanel=document.getElementById('guidePanel');
const measureDockIds=['rtPanel','eqPanel','tfPanel','areaPanel','dlyPanel','alignBar'];
const stageEl=document.getElementById('stage');
function dockAdvanced(id, parentLevels=0, block=false){
  let e=document.getElementById(id); if(!e) return;
  while(parentLevels-->0 && e.parentElement) e=e.parentElement;
  e.classList.add('dockAdvanced'); if(block)e.classList.add('block');
}
function setupMeasureDocks(){
  measureDockIds.forEach(id=>{
    const p=document.getElementById(id); if(!p)return;
    p.classList.add('measureDock','floatingMeasurementDock'); if(stageEl) stageEl.appendChild(p);
    const close=p.querySelector('[id$="Close"]'); if(close){close.classList.add('dockClose');close.textContent='✕';close.title="Close";}
    const more=document.createElement('button');more.className='dockMoreBtn';more.type='button';more.textContent="More ▾";
    more.addEventListener('click',()=>{
      // The TF workspace must always be inspectable in the field. Before a
      // result exists, its result section explains the next measurement step.
      p.classList.toggle('expanded');
      more.textContent=p.classList.contains('expanded')?"Less ▴":"More ▾";
      if(p.id==='tfPanel' && p.classList.contains('expanded')) renderTFList();
      setTimeout(updateMeasureDockHeight,0);
    });
    if(close && close.parentElement){
      close.parentElement.insertBefore(more,close);
    } else {
      p.appendChild(more);
    }
  });
  const titles={rtPanel:'Reverberation · RT60',eqPanel:'SPL / EQ',tfPanel:'Transfer Function',areaPanel:'Area measurement',dlyPanel:'Delay measurement',alignBar:'Sub / Top alignment'};
  measureDockIds.forEach(id=>{const panel=document.getElementById(id);if(!panel)return;const head=document.createElement('div');head.className='floatingDockHead';const label=document.createElement('strong');label.textContent=titles[id];head.append(label);const actions=document.createElement('div');actions.className='floatingDockActions';const more=panel.querySelector('.dockMoreBtn'),close=panel.querySelector('.dockClose');if(more)actions.append(more);if(close)actions.append(close);head.append(actions);panel.prepend(head)});
  // heavy/advanced sections stay hidden until "More"
  ['tfCanvas','tfModeSeg','tfGeqList','tfInfo','eqPosList','eqList','combResult','areaList','areaEqCanvas','areaEqList','areaCombResult','rtCanvas'].forEach(id=>dockAdvanced(id,0,true));
  ['tfSmooth','tfCohGate'].forEach(id=>dockAdvanced(id,1));
  // TF starts as a compact live workspace. Deep diagnostics and less-frequent
  // actions move behind "More", leaving most of the screen to the graph.
  dockAdvanced('tfCorrFill',2);
  dockAdvanced('tfUtilityBtns');
  ['eqModeSwitchA','eqModeSeg','cutOnlySeg','areaModeSeg','areaCutSeg','dlyCountSeg','rtLevel','rtRange'].forEach(id=>dockAdvanced(id,1));
  dockAdvanced('tfModeSeg',0);
  dockAdvanced('tfTargetCtrl',0);
  // area EQ button is advanced
  dockAdvanced('areaEqBtn');
}
function updateMeasureDockHeight(){
  const open=measureDockIds.map(id=>document.getElementById(id)).find(p=>p&&p.classList.contains('open'));
  if(open){stageEl.style.setProperty('--measure-h',(innerWidth>=1000?0:open.offsetHeight)+'px');stageEl.classList.add('measure-open');}
  else{stageEl.style.setProperty('--measure-h','0px');stageEl.classList.remove('measure-open');}
  if(typeof resize==='function')resize();
  if(typeof v5SyncRail==='function')v5SyncRail();
}
setupMeasureDocks();
['calPanel','savePanel'].forEach(id=>{const p=document.getElementById(id);if(p)modalBg.appendChild(p);});
function showModal(p){
  if(!p) return;
  setAlign(false); closeModals(); p.classList.add('open');if(innerWidth>=1000&&p.classList.contains('floatingMeasurementDock'))p.classList.add('expanded');
  if(p.classList.contains('measureDock')){modalBg.classList.remove('show');setTimeout(updateMeasureDockHeight,0);}
  else modalBg.classList.add('show');
}
function restoreRt60Generator(previous=rt60PreviousGenerator){
  if(previous===false)return;
  previous=previous&&typeof previous==='object'?previous:rt60PreviousGenerator;
  if(!previous)return;
  if(previous.on){genType=previous.type;setGenTypeUI(genType);genStart({preserveTfSync:true,autoSync:false});}
  else genStop();
  rt60PreviousGenerator=null;
}
function abortRT60(restoreGenerator=true){
  if(rt60State==='idle'&&!rt60Timer&&!rt60ArmTimer&&!rt60CutTimer&&!rt60FinishTimer)return;
  rt60State='idle';
  if(rt60Timer){ clearInterval(rt60Timer); rt60Timer=null; }
  if(rt60ArmTimer){clearTimeout(rt60ArmTimer);rt60ArmTimer=null;}
  if(rt60CutTimer){clearTimeout(rt60CutTimer);rt60CutTimer=null;}
  if(rt60FinishTimer){clearTimeout(rt60FinishTimer);rt60FinishTimer=null;}
  if(analyser) analyser.smoothingTimeConstant=0;
  restoreRt60Generator(restoreGenerator);
  if(rtStatus) rtStatus.textContent="The measurement was cancelled.";
}
function closeModals(){
  alignOn=false;document.getElementById('alignBar')?.classList.remove('show');stageEl?.classList.remove('bar-open');
  abortRT60();
  ['rtPanel','eqPanel','calPanel','tfPanel','areaPanel','dlyPanel','alignBar','savePanel','guidePanel'].forEach(id=>{const p=document.getElementById(id);if(p){p.classList.remove('open','expanded');const m=p.querySelector('.dockMoreBtn');if(m)m.textContent="More ▾";}});
  modalBg.classList.remove('show');
  if(typeof updateMeasureDockHeight==='function') updateMeasureDockHeight();
}
modalBg.addEventListener('click',e=>{ if(e.target===modalBg) closeModals(); });
document.addEventListener('keydown',e=>{ if(e.key==='Escape') closeModals(); });
safeOn('guideBtn','click',()=>showModal(guidePanel));
safeOn('guideClose','click',closeModals);

const areaPanel=document.getElementById('areaPanel');
document.querySelectorAll('#eqModeSwitchB button').forEach(b=>b.addEventListener('click',function(){
  if(this.dataset.go==='avg'){ showModal(eqPanel); updateEqUI(); }
}));
function openAreas(){
  renderAreaList();
  document.querySelectorAll('#areaModeSeg button').forEach(b=>b.classList.toggle('on', b.dataset.m===eqMode));
  document.querySelectorAll('#areaCutSeg button').forEach(b=>b.classList.toggle('on', (b.dataset.co==='1')===cutOnly));
  showModal(areaPanel);
}
safeOn('areaClose', 'click',closeModals);
safeOn('areaMeasBtn', 'click',()=>pickSource(measureArea,5000));
let pendingMeasureFn=null, pendingDur=5000, pendingSourceOptions=null;
const srcOverlay=document.getElementById('srcOverlay');
function pickSource(fn, dur, options){
  if(!running){ alert("First turn on the microphone."); return; }
  pendingMeasureFn=fn;pendingDur=dur||5000;pendingSourceOptions=options||{};
  const allowed=Array.isArray(pendingSourceOptions.allowed)?pendingSourceOptions.allowed:['pink','sweep','external','external-sweep'];
  const title=document.querySelector('#srcBox .srcTitle');if(title)title.textContent=pendingSourceOptions.title||"Choose a measurement signal";
  document.querySelectorAll('#srcBox button[data-src]').forEach(btn=>{btn.style.display=btn.dataset.src==='cancel'||allowed.includes(btn.dataset.src)?'':'none';});
  srcOverlay.classList.add('show');
}
srcOverlay.addEventListener('click',e=>{ if(e.target===srcOverlay){srcOverlay.classList.remove('show');pendingMeasureFn=null;pendingSourceOptions=null;} });
document.querySelectorAll('#srcBox button').forEach(b=>b.addEventListener('click',function(){
  srcOverlay.classList.remove('show');
  const src=this.dataset.src,fn=pendingMeasureFn,dur=pendingDur;pendingMeasureFn=null;pendingSourceOptions=null;
  if(src==='cancel'||!fn) return;
  runWithSource(src,fn,dur);
}));
function setGenTypeUI(kind){
  document.querySelectorAll('#genType button').forEach(x=>x.classList.toggle('on', x.dataset.t===kind));
  document.getElementById('genFreqWrap').style.display='none';
  document.getElementById('genSweepWrap').style.display = kind==='sweep'?'flex':'none';
}
function isSweepSource(kind){return kind==='sweep'||kind==='sub-sweep'||kind==='crossover-sweep'||kind==='external-sweep';}
const DELAY_SOURCE_OPTIONS={allowed:['pink','sweep','sub-sweep','external','external-sweep']};
function runWithSource(kind, measureFn, durMs){
  cancelManagedSourceRun(false);
  durMs=durMs||5000;
  const subSweep=kind==='sub-sweep',crossoverSweep=kind==='crossover-sweep';
  if(subSweep||crossoverSweep)kind='sweep';
  const previousSweep={low:genSweepLow,high:genSweepHigh,duration:genSweepDur};
  managedSweepRestore=()=>{genSweepLow=previousSweep.low;genSweepHigh=previousSweep.high;genSweepDur=previousSweep.duration;};
  if(subSweep){genSweepLow=25;genSweepHigh=160;genSweepDur=6;}
  if(crossoverSweep){genSweepLow=Math.max(20,xoverF/2);genSweepHigh=Math.min(20000,xoverF*2);genSweepDur=6;}
  if(kind==='sweep') durMs=Math.max(durMs, genSweepDur*1000+1200);
  if(kind==='external'||kind==='external-sweep'){ measureFn(kind); return; }
  const prevOn=genOn, prevType=genType;
  const preserveTfSync=!!measureFn.preserveTfSync||crossoverSweep||[verifyTfWorkflow,tfMeasure,captureTfTraceFromSource].includes(measureFn);
  genType=kind;genSweepSingleShot=kind==='sweep';setGenTypeUI(kind);genStart(kind==='sweep'?{sweepDelayMs:1650,preserveTfSync,autoSync:false}:{preserveTfSync,autoSync:false});
  managedSourceStartTimer=setTimeout(()=>{managedSourceStartTimer=null;measureFn(crossoverSweep?'crossover-sweep':subSweep?'sub-sweep':kind);}, 1100);
  managedSourceRestoreTimer=setTimeout(()=>{
    managedSourceRestoreTimer=null;
    managedSweepRestore?.();managedSweepRestore=null;
    genSweepSingleShot=false;if(prevOn){ genType=prevType; setGenTypeUI(prevType); genStart({preserveTfSync:true,autoSync:false}); }
    else genStop();
  }, 1100+durMs+300);
}

safeOn('areaCombBtn', 'click',()=>runCombCheck('areaCombResult'));
safeOn('areaResetBtn', 'click',()=>{
  areas=[];
  { const cr=document.getElementById('areaCombResult'); if(cr){ cr.style.display='none'; cr.innerHTML=''; } }
  const ac=document.getElementById('areaEqCanvas'); if(ac) ac.style.display='none';
  const al=document.getElementById('areaEqList'); if(al) al.innerHTML='';
  eqMarks=null; eqCurveData=null; hideGeqDock();
  renderAreaList();
});
safeOn('areaEqBtn', 'click',suggestAreaEQ);
function suggestAreaEQ(){
  if(!areas.length){ alert("Measure at least one area."); return; }
  const n=GEQ.length;
  const avg=new Array(n);
  for(let k=0;k<n;k++){ let p=0; areas.forEach(a=>p+=db2lin(a.db[k])); avg[k]=10*Math.log10(p/areas.length+1e-12); }
  const resp=avg.map((d,k)=> d - (micCal?micCalAt(GEQ[k]):0));
  const rel=relByLevel(resp);
  const corr=buildCorr(resp, rel);
  eqMarks=[]; for(let k=0;k<n;k++){ if(corr[k]!=null && Math.abs(corr[k])>=1.0) eqMarks.push({f:GEQ[k],gain:corr[k],type:corr[k]<0?'cut':'boost'}); }
  eqCurveData={freqs:GEQ.slice(), corr:corr.slice()};

  const cv2=document.getElementById('areaEqCanvas'); cv2.style.display='block'; drawGEQ(cv2,GEQ,corr);

  const head = "<div class=\"sub\" style=\"margin-bottom:6px; color:var(--text); font-weight:600;\">Average of " + areas.length + " areas · target " + (targetMode==='house'?'House':"Flat") + ':</div>';
  document.getElementById('areaEqList').innerHTML = head + (eqMode==='param' ? corrParamHtml(corr) : corrGridHtml(corr, null));
}

function updateAreaMeasBtn(){
  const b=document.getElementById('areaMeasBtn'), meas=areaState==='measuring';
  b.textContent = meas?"Measuring… hold steady":"Measure a new area (5s)"; b.style.opacity=meas?.5:1;
}
function measureArea(){
  if(!running){ alert("First turn on the microphone."); return; }
  if(areas.length>=4){ alert("You have reached 4 areas - delete one to add."); return; }
  if(measureBusy()){ alert("Another measurement is active - wait for it to end."); return; }
  unfreezeForMeasure();
  const srcData = floatData;
  areaAccum=new Float64Array(srcData.length); areaFrames=0; areaState='measuring';
  updateAreaMeasBtn();
  areaMeasureTimer=setTimeout(()=>{
    areaMeasureTimer=null;if(!running||!audioCtx){areaState='idle';updateAreaMeasBtn();return;}
    const bins=areaAccum.length, nyq=audioCtx.sampleRate/2, R6=Math.pow(2,1/6);
    const db=GEQ.map(fc=>10*Math.log10(binOverlapLinearPower(areaAccum,fc/R6,fc*R6,nyq,areaFrames)+1e-12));
    const idx=areas.length;
    areas.push({name:AREA_NAMES[idx], color:AREA_COLORS[idx], db, show:true});
    areaState='idle'; updateAreaMeasBtn(); renderAreaList();
  },5000);
}
function renderAreaList(){
  const box=document.getElementById('areaList');
  if(!areas.length){ box.innerHTML="<div class=\"sub\">No zones yet — measure the first one.</div>"; return; }
  box.innerHTML=areas.map((a,i)=>
    '<div class="areaRow"><span class="dot" style="background:'+a.color+'"></span>'+
    '<span class="nm">'+a.name+'</span>'+
    '<button data-show="'+i+'" class="'+(a.show?'on':'')+'">'+(a.show?"Visible":"Hidden")+'</button>'+
    '<button data-del="'+i+"\">Delete</button></div>").join('');
  box.querySelectorAll('[data-show]').forEach(b=>b.addEventListener('click',()=>{
    const i=+b.dataset.show; areas[i].show=!areas[i].show; renderAreaList();
  }));
  box.querySelectorAll('[data-del]').forEach(b=>b.addEventListener('click',()=>{
    areas.splice(+b.dataset.del,1);
    areas.forEach((a,i)=>{ a.color=AREA_COLORS[i]; if(AREA_NAMES.includes(a.name)) a.name=AREA_NAMES[i]; });
    renderAreaList();
  }));
}

tfPanel=document.getElementById('tfPanel');
safeOn('tfClose', 'click',closeModals);
safeOn('tfSwapBtn', 'click',function(){ tfSwap=!tfSwap; resetTfAutoDelay(); resetDistanceCalibration(); this.classList.toggle('on',tfSwap); });
function setTfOverlay(on){
  tfOverlay=on;
  const a=document.getElementById('tfOverlayBtn'), b=document.getElementById('tfOverlayHdr');
  if(a) a.classList.toggle('on',on);
  if(b) b.classList.toggle('on',on);
}
safeOn('tfOverlayBtn', 'click',()=>setTfOverlay(!tfOverlay));
safeOn('tfMeasBtn', 'click',()=>pickSource(tfMeasure,6000));
safeOn('tfCsvBtn', 'click',tfExportCsv);

function tfWorkflowSignalPresent(data){
  if(!data||!data.length)return false;
  let peak=-120;
  const sr=audioCtx?.sampleRate||48000,first=tfMeasurementProfile==='sub'?Math.max(1,Math.floor(25*data.length*2/sr)):0,last=tfMeasurementProfile==='sub'?Math.min(data.length-1,Math.ceil(tfSubUpperHz*data.length*2/sr)):data.length-1;
  for(let i=first;i<=last;i++)if(data[i]>peak)peak=data[i];
  return peak>-85;
}
function evaluateTfVerification(coherence,gate,signalsOk){
  if(!signalsOk)return {ok:false,passing:0,checked:0,mean:0,reason:"There is not enough signal on both channels"};
  const values=(coherence||[]).filter(Number.isFinite),checked=values.length;
  const passing=values.filter(c=>c>=Math.max(.4,gate)).length;
  const required=Math.max(3,Math.ceil(checked*.3));
  const mean=checked?values.reduce((sum,c)=>sum+c,0)/checked:0;
  const ok=checked>=3&&passing>=required;
  return {ok,passing,checked,mean,reason:ok?'':"Coherence is too low in the measurement range"};
}
function tfWorkflowQuality(){
  if(!running||!analyserRef||!audioCtx)return {ok:false,reason:"There is no active dual-channel measurement"};
  const signalsOk=tfWorkflowSignalPresent(floatData)&&tfWorkflowSignalPresent(floatDataRef);
  const snap=tfCurrentSnapshot();
  if(!snap)return {ok:false,reason:"No TF data yet"};
  const coherence=[];
  const {lo,hi}=tfMeasurementBand(),gate=Math.max(.4,tfCohGate);
  for(const f of GEQ){
    if(f<lo||f>hi)continue;
    const k=Math.min(snap.coh.length-1,Math.max(1,Math.round(f*TF_FFT_N/snap.sr)));
    const c=snap.coh[k];
    if(Number.isFinite(c))coherence.push(c);
  }
  return evaluateTfVerification(coherence,gate,signalsOk);
}
function setTfViewMode(view){
  tfViewMode=['magnitude','phase','coherence'].includes(view)?view:'magnitude';
  showTfPhase=tfViewMode==='phase';showTfCoh=tfViewMode==='coherence';window.tfViewMode=tfViewMode;
  const states={tfProMag:'magnitude',tfProPhase:'phase',tfProCohBtn:'coherence',tfPhaseToggleBtn:'phase',tfCohToggleBtn:'coherence',qbPhase:'phase',qbCoh:'coherence'};
  Object.entries(states).forEach(([id,state])=>document.getElementById(id)?.classList.toggle('on',tfViewMode===state));
  const tools=document.getElementById('tfPhaseTools');if(tools){tools.dataset.view=tfViewMode;tools.classList.toggle('show',tfViewMode==='phase'||tfViewMode==='coherence');}
}
window.setTfViewMode=setTfViewMode;window.tfViewMode=tfViewMode;
function setTfPhaseAndCoherence(on){
  // Verification collects both quantities without forcing a split/overlay view.
  if(!on)setTfViewMode('magnitude');else setTfViewMode(tfViewMode);
}
function syncTfWorkflowUi(message,tone){
  const busy=measureBusy();
  const sync=document.getElementById('tfAutoDelayBtn');
  const verify=document.getElementById('tfVerifyBtn');
  const trace=document.getElementById('tfTraceBtn');
  const eq=document.getElementById('tfMeasBtn');
  const info=document.getElementById('tfDelayInfo');
  if(sync){sync.classList.toggle('on',tfDelayReady);sync.textContent=tfDelayReady?'✓ 1 · TF '+tfDelayMs.toFixed(2)+'ms':"1 · Sync TF";sync.disabled=busy;}
  if(verify){verify.classList.toggle('on',tfWorkflowVerified);verify.textContent=tfWorkflowVerifying?"2 · Verifying…":tfWorkflowVerified?"✓ 2 · TF verified":"2 · Verify TF";verify.disabled=busy||!tfDelayReady;}
  // Trace capture is intentionally independent of sync/verification. The
  // resulting trace carries its trust state instead of silently blocking.
  if(trace)trace.disabled=busy;
  if(eq)eq.disabled=busy||!tfWorkflowVerified;
  if(info){
    info.classList.remove('ready','warn');
    if(tone)info.classList.add(tone);
    if(message)info.innerHTML=message;
    else if(!tfDelayReady)info.innerHTML="<b>Step 1:</b> Play a broadband signal, then sync TF";
    else if(!tfWorkflowVerified)info.innerHTML='<b>✓ TF '+tfDelayMs.toFixed(2)+'ms</b> '+tfDelayQualityText+" · <b>Step 2:</b> Verify phase and coherence";
    else {info.classList.add('ready');info.innerHTML="<b>✓ TF ready</b> · Choose Capture Trace or Measure EQ";}
  }
}
function cancelTfWorkflowVerification(){
  if(tfWorkflowVerifyTimer){clearTimeout(tfWorkflowVerifyTimer);tfWorkflowVerifyTimer=null;}
  tfWorkflowVerifying=false;tfSweepAcquiring=false;
}
function verifyTfWorkflow(sourceKind='external',options={}){
  if(!tfDelayReady){v3Toast("First do TF sync");return;}
  if(measureBusy()){v3Toast("Another measurement is active - wait for it to end");return;}
  const verifyMs=isSweepSource(sourceKind)?Math.max(3000,(genSweepDur+1)*1000):2000;
  setTfPhaseAndCoherence(true);
  tfWorkflowVerified=false;tfWorkflowVerifying=true;
  tfSweepAcquiring=isSweepSource(sourceKind);
  tfPxx.fill(0);tfPyy.fill(0);tfPxyRe.fill(0);tfPxyIm.fill(0);
  syncTfWorkflowUi("<b>Step 2:</b> Collecting phase and coherence for 2 seconds…");
  tfWorkflowVerifyTimer=setTimeout(()=>{
    tfWorkflowVerifyTimer=null;tfWorkflowVerifying=false;tfSweepAcquiring=false;
    const q=tfWorkflowQuality();
    tfWorkflowVerified=!!q.ok;
    if(q.ok){
      syncTfWorkflowUi("<b>✓ Step 2 complete</b> · "+q.passing+'/'+q.checked+" bands passed the coherence threshold · Choose Trace or EQ",'ready');
      v3Toast("Verified TF — Trace can be captured or EQ measured");
    }else{
      syncTfWorkflowUi("<b>Step 2 failed:</b> "+q.reason+" · Check levels, routing and reference and try again",'warn');
      v3Toast(q.reason);
    }
  },verifyMs);
}
safeOn('tfVerifyBtn','click',()=>pickSource(verifyTfWorkflow,3000));



window.tfPhaseCursorHz=window.tfPhaseCursorHz||1000;
window.tfPhaseGateEnabled=window.tfPhaseGateEnabled!==false;
window.tfPhaseUnwrap=!!window.tfPhaseUnwrap;
window.tfPhaseZeroAtCursor=!!window.tfPhaseZeroAtCursor;
window.getTfPhaseCursorInfo=function(freq,unwrap,zeroAtCursor){
  const snap=tfDisplaySnapshot||tfWorkingAverage;if(!snap||!snap.ph||!snap.coh)return null;
  const n=snap.ph.length,nyq=snap.sr/2;
  const k=Math.max(1,Math.min(n-1,Math.round(Number(freq||1000)/nyq*n)));
  const coh=Math.max(0,Math.min(1,snap.coh[k]||0));
  let ph=(snap.ph[k]||0)*180/Math.PI;
  // Cursor readout intentionally stays wrapped for a stable, intuitive value.
  if(zeroAtCursor)ph=0;
  return {phaseDeg:tfDelayReady&&coh>=tfCohGate?ph:NaN,coh,freq:k*snap.sr/(n*2),reliable:!!(tfDelayReady&&coh>=tfCohGate)};
};


const tfConfidenceHistory=[];
// Select the same upper median as sorting, without sorting entire FFT arrays.
function selectMedian(values){
  if(!values.length)return NaN;
  const middle=Math.floor(values.length/2);let left=0,right=values.length-1;
  while(left<right){
    const pivot=values[(left+right)>>>1];let i=left,j=right;
    while(i<=j){
      while(values[i]<pivot)i++;while(values[j]>pivot)j--;
      if(i<=j){const value=values[i];values[i]=values[j];values[j]=value;i++;j--;}
    }
    if(middle<=j)right=j;else if(middle>=i)left=i;else break;
  }
  return values[middle];
}
function tfBandConfidence(snap,lo=null,hi=null){
  if(lo===null)lo=tfMeasurementProfile==='sub'?25:80;if(hi===null)hi=tfMeasurementProfile==='sub'?tfSubUpperHz:12000;
  if(!snap||!snap.coh||!snap.mag)return {score:0,label:'LOW',coverage:0,meanCoh:0,stability:0,reason:'No TF data'};
  const vals=[], mags=[];
  for(let k=1;k<snap.coh.length;k++){
    const f=k*snap.sr/TF_FFT_N;if(f<lo||f>hi)continue;
    const c=snap.coh[k],m=snap.mag[k];
    if(Number.isFinite(c)&&Number.isFinite(m)){vals.push(c);if(c>=tfCohGate)mags.push(m);}
  }
  if(!vals.length)return {score:0,label:'LOW',coverage:0,meanCoh:0,stability:0,reason:'No usable bandwidth'};
  const meanCoh=vals.reduce((a,b)=>a+b,0)/vals.length;
  const coverage=vals.filter(c=>c>=tfCohGate).length/vals.length;
  const now=Date.now();
  const med=selectMedian(mags);
  tfConfidenceHistory.push({t:now,med,meanCoh,coverage});
  while(tfConfidenceHistory.length>8||tfConfidenceHistory[0]?.t<now-5000)tfConfidenceHistory.shift();
  const recent=tfConfidenceHistory.filter(x=>Number.isFinite(x.med));
  let stability=.5;
  if(recent.length>=3){
    const av=recent.reduce((a,x)=>a+x.med,0)/recent.length;
    const sd=Math.sqrt(recent.reduce((a,x)=>a+(x.med-av)*(x.med-av),0)/recent.length);
    stability=Math.max(0,Math.min(1,1-sd/2.5));
  }
  const score=Math.max(0,Math.min(1,.48*meanCoh+.34*coverage+.18*stability));
  const label=score>=.78&&coverage>=.62?'HIGH':score>=.56&&coverage>=.38?'MEDIUM':'LOW';
  let reason=label==='HIGH'?'Stable TF':coverage<.38?'Low coherent bandwidth':meanCoh<Math.max(.5,tfCohGate)?'Low coherence':'Unstable response';
  return {score,label,coverage,meanCoh,stability,reason};
}
window.tfBandConfidence=tfBandConfidence;

function tfCurrentSnapshot(){
  if(!analyserRef || !audioCtx) return null;
  computeComplexTf();
  const cached=tfCurrentSnapshot.cached;
  if(cached&&cached.context===audioCtx&&cached.frame===computeComplexTf.frame&&cached.gate===tfCohGate&&cached.snapshot.delayMs===tfDelayMs)return cached.snapshot;
  const n=TF_FFT_N/2, mag=new Float32Array(n), ph=new Float32Array(n), coh=new Float32Array(n),refDb=new Float32Array(n),micDb=new Float32Array(n);
  const vals=[],refVals=[],normalizationBand=tfMeasurementProfile==='sub'?tfMeasurementBand():{lo:200,hi:5000};
  for(let k=1;k<n;k++){
    const pxx=tfPxx[k], pyy=tfPyy[k], ps=tfPxyRe[k]*tfPxyRe[k]+tfPxyIm[k]*tfPxyIm[k];
    const c=Math.max(0,Math.min(1,ps/(pxx*pyy+1e-20)));
    const m=10*Math.log10((pyy+1e-20)/(pxx+1e-20));
    refDb[k]=10*Math.log10(pxx+1e-20);micDb[k]=10*Math.log10(pyy+1e-20);
    mag[k]=m; ph[k]=Math.atan2(tfPxyIm[k],tfPxyRe[k]); coh[k]=c;
    const f=k*audioCtx.sampleRate/TF_FFT_N;
    if(c>=Math.max(.55,tfCohGate) && f>=normalizationBand.lo && f<=normalizationBand.hi && Number.isFinite(m)){vals.push(m);refVals.push(refDb[k]);}
  }
  const offset=vals.length?selectMedian(vals):0;
  const refOffset=refVals.length?selectMedian(refVals):0;
  const snap={mag,ph,coh,offset,refDb,micDb,refOffset,sr:audioCtx.sampleRate,delayMs:tfDelayMs,t:Date.now()}; snap.confidence=tfBandConfidence(snap);tfCurrentSnapshot.cached={context:audioCtx,frame:computeComplexTf.frame,gate:tfCohGate,snapshot:snap};return snap;
}
function tfNormalizedMagnitude(snap,k){
  return (snap?.mag?.[k]||0)-(Number.isFinite(snap?.offset)?snap.offset:0);
}

function syncTfAverageUi(state='waiting',detail='WAITING'){
  const el=document.getElementById('tfAverageState');if(!el)return;
  el.dataset.state=state;el.textContent='AVERAGE · '+detail;
}
function syncTfFieldGuide(step,title,detail,ready=false){
  const el=document.getElementById('tfFieldGuide');if(!el)return;el.dataset.state=ready?'ready':'action';el.innerHTML='<b>'+step+' · '+title+'</b><span>'+detail+'</span>';
}
function resetTfWorkingAverage(reason='WAITING'){
  tfWorkingAverage=null;tfAverageFrames=0;tfAverageLastUpdate=0;syncTfAverageUi('waiting',reason);
}
function updateTfWorkingAverage(live){
  if(!live)return null;
  const goodSignal=tfHasReferenceSignal(),confidence=live.confidence||tfBandConfidence(live);
  if(!goodSignal){const held=tfWorkingAverage&&tfAverageFrames>=18&&tfWorkingAverage.confidence?.label==='HIGH';syncTfAverageUi(held?'stable':'paused',held?'HELD · STABLE':'PAUSED · PLAY SIGNAL');syncTfFieldGuide(held?'4':'1',held?"The result is saved on the screen":"Play continuous Pink Noise",held?"You can check and click Capture":"Connect the same signal to the system and REF 2",held);return tfWorkingAverage;}
  if(!tfDelayReady){syncTfAverageUi('paused','PAUSED · SYNC DELAY');syncTfFieldGuide('2',"Click TF sync","Keep the signal playing while syncing");return tfWorkingAverage;}
  if(!tfWorkflowVerified){syncTfAverageUi('paused','PAUSED · VERIFY');syncTfFieldGuide('3',"Click Verify TF","Keep the signal playing throughout the verification");return tfWorkingAverage;}
  if(confidence.label==='LOW'){syncTfAverageUi('paused','PAUSED · LOW COHERENCE');syncTfFieldGuide("Check","The measurement is not reliable","Increase the reference level and check routing, noise and delay");return tfWorkingAverage;}
  const now=performance.now();if(now-tfAverageLastUpdate<90)return tfWorkingAverage;tfAverageLastUpdate=now;
  if(!tfWorkingAverage||tfWorkingAverage.mag.length!==live.mag.length){
    tfWorkingAverage={...live,mag:new Float32Array(live.mag),ph:new Float32Array(live.ph),coh:new Float32Array(live.coh),refDb:new Float32Array(live.refDb),micDb:new Float32Array(live.micDb)};tfAverageFrames=1;
  }else{
    tfAverageFrames++;
    const base=tfAverageMode==='fast'?.22:tfAverageMode==='precision'?.045:.10;
    const progressive=Math.max(base,1/Math.min(tfAverageFrames,40));
    for(let k=1;k<live.mag.length;k++){
      const quality=Math.max(0,Math.min(1,(live.coh[k]-tfCohGate)/Math.max(.05,1-tfCohGate)));
      if(quality<=0)continue;const a=progressive*quality;
      tfWorkingAverage.mag[k]+=a*(live.mag[k]-tfWorkingAverage.mag[k]);
      tfWorkingAverage.refDb[k]+=a*(live.refDb[k]-tfWorkingAverage.refDb[k]);tfWorkingAverage.micDb[k]+=a*(live.micDb[k]-tfWorkingAverage.micDb[k]);
      tfWorkingAverage.coh[k]+=.12*(live.coh[k]-tfWorkingAverage.coh[k]);
      const x=(1-a)*Math.cos(tfWorkingAverage.ph[k])+a*Math.cos(live.ph[k]),y=(1-a)*Math.sin(tfWorkingAverage.ph[k])+a*Math.sin(live.ph[k]);tfWorkingAverage.ph[k]=Math.atan2(y,x);
    }
    tfWorkingAverage.offset+=(progressive)*(live.offset-tfWorkingAverage.offset);tfWorkingAverage.refOffset+=progressive*(live.refOffset-tfWorkingAverage.refOffset);tfWorkingAverage.t=Date.now();tfWorkingAverage.confidence=confidence;
  }
  const stable=tfAverageFrames>=18&&confidence.label==='HIGH';syncTfAverageUi(stable?'stable':'acquiring',(stable?'STABLE · ':'ACQUIRING · ')+tfAverageFrames);syncTfFieldGuide(stable?'4':'4',stable?"Ready for Trace capture":"Collecting working average",stable?"Leave the signal playing and press Capture":"keep the signal playing "+tfAverageFrames+'/18',stable);
  return tfWorkingAverage;
}
safeOn('tfAverageReset','click',()=>{resetTfWorkingAverage('RESET');v3Toast("TF average reset");});
document.querySelectorAll('[data-tf-average]').forEach(btn=>btn.addEventListener('click',()=>{tfAverageMode=btn.dataset.tfAverage;document.querySelectorAll('[data-tf-average]').forEach(x=>x.classList.toggle('on',x===btn));resetTfWorkingAverage(tfAverageMode.toUpperCase());}));

// V5.5.3 Trace Manager + Spatial Average
function v552CloneArray(a){return a?Array.from(a):[];}
function v552SpatialAverage(indices){
  const selected=indices.map(i=>tfTraces[i]).filter(Boolean);
  if(selected.length<2)return {ok:false,reason:'Select at least two traces'};
  const type=selected[0].type;
  if(selected.some(t=>t.type!==type))return {ok:false,reason:'Average traces of the same type'};
  const idx=tfTraces.length+1,color=nextTraceColor();
  if(type==='rta'){
    const n=selected[0].values?.length||0;
    if(!n||selected.some(t=>t.values?.length!==n))return {ok:false,reason:'Trace sizes do not match'};
    const values=new Array(n).fill(0);
    for(let k=0;k<n;k++){
      // Existing RTA trace values are normalized display-domain values; average the canonical captured values.
      let sum=0;for(const t of selected)sum+=t.values[k];values[k]=sum/selected.length;
    }
    const out={type:'rta',visible:true,name:'AVG '+selected.length,color,values,bands:selected[0].bands,t:Date.now(),spatialAverage:true,sourceCount:selected.length};
    tfTraces.push(out);renderTfTraceLegend();return {ok:true,trace:out};
  }
  if(type==='tf'){
    const n=selected[0].mag?.length||0;
    if(!n||selected.some(t=>t.mag?.length!==n))return {ok:false,reason:'TF trace sizes do not match'};
    const mag=new Float32Array(n),coh=new Float32Array(n),ph=new Float32Array(n);
    for(let k=1;k<n;k++){
      let m=0,c=0,cr=0,ci=0,w=0;
      for(const t of selected){
        const q=Math.max(.05,Number.isFinite(t.coh[k])?t.coh[k]:0);
        m+=t.mag[k]*q;c+=t.coh[k];cr+=Math.cos(t.ph[k])*q;ci+=Math.sin(t.ph[k])*q;w+=q;
      }
      mag[k]=m/w;coh[k]=c/selected.length;ph[k]=Math.atan2(ci,cr);
    }
    const verified=selected.every(t=>t.verified===true);
    const out={type:'tf',visible:true,name:'AVG TF '+selected.length+(verified?' · Verified':' · Unverified'),color,mag,coh,ph,offset:selected.reduce((a,t)=>a+(t.offset||0),0)/selected.length,sr:selected[0].sr,delayMs:selected.reduce((a,t)=>a+(t.delayMs||0),0)/selected.length,t:Date.now(),spatialAverage:true,sourceCount:selected.length,verified,status:verified?'Verified':'Unverified'};
    out.confidence=typeof tfBandConfidence==='function'?tfBandConfidence(out):null;
    tfTraces.push(out);renderTfTraceLegend();return {ok:true,trace:out};
  }
  return {ok:false,reason:'Unsupported trace type'};
}
window.v552SpatialAverage=v552SpatialAverage;
window.v552GetTraces=()=>tfTraces;
window.v552RenameTrace=(i,name)=>{if(tfTraces[i]&&typeof name==='string'&&name.trim()){tfTraces[i].name=name.trim().slice(0,40);renderTfTraceLegend();return true}return false};
window.v552ToggleTrace=i=>{if(!tfTraces[i])return false;tfTraces[i].visible=tfTraces[i].visible===false;renderTfTraceLegend();return true};
window.v552DeleteTrace=i=>{if(!tfTraces[i])return false;tfTraces.splice(i,1);renderTfTraceLegend();return true};

function renderTfTraceLegend(){
  const el=document.getElementById('tfTraceLegend');
  if(el) el.innerHTML=tfTraces.filter(t=>t.type!=='rta').map(t=>'<span><i style="background:'+t.color+'"></i>'+escapeHtml(t.name)+' <b class="tfTraceStatus '+(t.verified===true?'verified':'unverified')+'">'+(t.verified===true?'Verified':'Unverified')+'</b></span>').join('');
  if(typeof v5RenderTraceRail==='function') v5RenderTraceRail();
}
function tfMicOnlySnapshot(){
  if(!audioCtx||!floatData||!floatData.length)return null;
  const n=TF_FFT_N/2,mag=new Float32Array(n),ph=new Float32Array(n),coh=new Float32Array(n);
  const srcN=floatData.length,nyq=audioCtx.sampleRate/2,values=[];
  for(let k=1;k<n;k++){
    const f=k*audioCtx.sampleRate/TF_FFT_N;
    const src=Math.max(1,Math.min(srcN-1,Math.round(f/nyq*(srcN-1))));
    const v=Number.isFinite(floatData[src])?floatData[src]:-120;
    mag[k]=v;coh[k]=1;if(f>=200&&f<=5000)values.push(v);
  }
  values.sort((a,b)=>a-b);
  return {mag,ph,coh,offset:values.length?values[Math.floor(values.length/2)]:0,sr:audioCtx.sampleRate,delayMs:0,t:Date.now(),captureKind:'mic-spectrum'};
}
function cloneTfSnapshot(snapshot){
  if(!snapshot)return null;const copy={...snapshot};
  for(const key of ['mag','ph','coh','refDb','micDb'])if(snapshot[key])copy[key]=new Float32Array(snapshot[key]);
  return copy;
}
function captureTfTrace(){
  if(!running){ alert("Start audio first."); return; }
  if(measureBusy()){ alert("Another measurement is active - wait for it to end."); return; }
  const verified=!!(analyserRef&&tfDelayReady&&tfWorkflowVerified&&tfWorkingAverage&&tfAverageFrames>=18&&tfWorkingAverage.confidence?.label==='HIGH'&&(!tfHasReferenceSignal()||tfWorkflowQuality().ok));
  const current=tfHasReferenceSignal()?tfCurrentSnapshot():tfMicOnlySnapshot();
  const s=verified&&tfWorkingAverage?{...tfWorkingAverage,mag:new Float32Array(tfWorkingAverage.mag),ph:new Float32Array(tfWorkingAverage.ph),coh:new Float32Array(tfWorkingAverage.coh),refDb:new Float32Array(tfWorkingAverage.refDb),micDb:new Float32Array(tfWorkingAverage.micDb),t:Date.now(),captureKind:'working-average'}:cloneTfSnapshot(current); if(!s) return;
  const idx=tfTraces.length+1;
  s.type='tf';s.visible=true;s.verified=verified;s.status=verified?'Verified':'Unverified';
  s.name='TF '+idx+' · '+s.status;s.color=nextTraceColor();
  tfTraces.push(s); if(tfTraces.length>24) tfTraces.shift();
  renderTfTraceLegend(); v3Toast(verified?"Captured verified TF":"Captured unverified TF · Unverified");
}
function captureTfTraceFromSource(sourceKind){
  if(tfTraceCapturePending)return;
  tfTraceCapturePending=true;
  const waitMs=sourceKind==='sweep'?Math.round(genSweepDur*1000+700):1800;
  syncTfWorkflowUi("<b>Step 3:</b> Collecting a stable average from the selected source…");
  v3Toast(sourceKind==='external'?"Waits for the external source and then captures Trace":"The generator is active · capturing Trace in a moment");
  tfTraceCaptureTimer=setTimeout(()=>{
    tfTraceCaptureTimer=null;tfTraceCapturePending=false;
    captureTfTrace();
    syncTfWorkflowUi();
  },waitMs);
}
function requestTfTraceCapture(){
  if(!running){v3Toast("Start audio first");return;}
  if(measureBusy()){v3Toast("Another measurement is active - wait for it to end");return;}
  if(tfWorkingAverage&&tfAverageFrames>=18&&tfWorkflowVerified&&tfDelayReady&&tfWorkingAverage.confidence?.label==='HIGH'){
    captureTfTrace();return;
  }
  pickSource(captureTfTraceFromSource,2600,{
    title:"Which source to use for capturing the trace?",
    allowed:['pink','sweep','external']
  });
}
function captureWorkspaceTrace(){
  if(!running){v3Toast("Start audio first");return;}
  if(v5WorkspaceMode==='tf'){
    requestTfTraceCapture();return;
  }
  const idx=tfTraces.length+1;
  tfTraces.push({type:'rta',visible:true,name:(mode==='spec'?'Waterfall ':'RTA ')+idx,color:nextTraceColor(),values:lastV.slice(),bands:BANDS,t:Date.now()});
  if(tfTraces.length>24)tfTraces.shift();
  renderTfTraceLegend();v3Toast("Trace captured for comparison");
}
safeOn('tfTraceBtn','click',requestTfTraceCapture);
safeOn('tfTraceClearBtn','click',()=>{tfTraces=[];renderTfTraceLegend();v3Toast("Traces have been cleared");});

function tfMagY(db,plotH){ const range=18; return plotH/2 - Math.max(-range,Math.min(range,db))/range*(plotH*.46); }
function tfHasReferenceSignal(){
  if(refChannel < 0) return false;
  if(!floatDataRef || !floatDataRef.length) return false;
  let peak=-120;
  // Inspect every low-frequency bin: sparse scans can miss bass-only signals.
  return tfWorkflowSignalPresent(floatDataRef);
}
let tfDisplaySnapshot=null;
const TF_DELTA_COLORS=['rgba(239,68,68,.82)','rgba(249,115,22,.78)','rgba(250,204,21,.74)','rgba(132,204,22,.72)','rgba(34,211,238,.74)','rgba(14,165,233,.78)','rgba(37,99,235,.82)'];
function tfDeltaBucket(db){return db>=8?0:db>=4?1:db>=1.5?2:db>-1.5?3:db>-4?4:db>-8?5:6;}
function tfDrawTrustGuide(W,plotH,verified,reason){
  ctx.save();
  ctx.textAlign='right';
  ctx.fillStyle=verified?(sunMode?'#278052':'#8bbba1'):(sunMode?'#7b6847':'#b5a17c');
  ctx.font="500 9px Arial";
  ctx.fillText(verified?'Verified · ready to tune':'Unverified · verify before tuning',W-12,32,W*.42);
  ctx.restore();
}
function tfDrawMagnitudeView(W,plotH,nyquist){
  const liveSignal=tfHasReferenceSignal();const live=liveSignal?tfCurrentSnapshot():tfWorkingAverage;if(!live)return;tfDisplaySnapshot=live;const working=liveSignal?updateTfWorkingAverage(live):tfWorkingAverage;if(!liveSignal){const stableHeld=!!(working&&tfAverageFrames>=18&&working.confidence?.label==='HIGH');syncTfAverageUi(stableHeld?'stable':'paused',stableHeld?'HELD · STABLE':'HELD · UNVERIFIED');syncTfFieldGuide(stableHeld?'4':"Check",stableHeld?"The verified result was saved on the screen":"Unverified result saved",stableHeld?"You can check and click Capture":"Play signal again, complete verification and wait for Stable",stableHeld);}
  const inputTop=28,inputBottom=Math.max(105,Math.floor(plotH*.52)),deltaTop=inputBottom+25,deltaBottom=plotH-18;
  const inputY=db=>inputTop+(12-Math.max(-36,Math.min(12,db)))/48*(inputBottom-inputTop);
  const deltaY=db=>deltaTop+(12-Math.max(-12,Math.min(12,db)))/24*(deltaBottom-deltaTop);
  ctx.save();ctx.direction='ltr';ctx.font="9px Arial";ctx.textAlign='left';
  [-36,-24,-12,0,12].forEach(db=>{const y=inputY(db);ctx.strokeStyle=db===0?'rgba(245,158,11,.42)':'rgba(120,145,160,.14)';ctx.lineWidth=db===0?1.2:1;ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(W,y);ctx.stroke();ctx.fillStyle=sunMode?'#536b78':'#78909d';ctx.fillText((db>0?'+':'')+db,4,y-3);});
  [-12,0,12].forEach(db=>{const y=deltaY(db);ctx.strokeStyle=db===0?'rgba(231,238,242,.55)':'rgba(120,145,160,.14)';ctx.lineWidth=db===0?1.3:1;ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(W,y);ctx.stroke();ctx.fillStyle=sunMode?'#536b78':'#78909d';ctx.fillText((db>0?'+':'')+db,4,y-3);});
  // The colored band is the audible system difference between mixer reference and microphone.
  let prev=null;
  for(let px=0;px<=W;px+=3){const f=freqForX(px),k=Math.min(live.mag.length-1,Math.max(1,Math.round(f/live.sr*TF_FFT_N)));if(live.coh[k]<tfCohGate){prev=null;continue;}const p={x:px,ref:inputY(live.refDb[k]-live.refOffset),mic:inputY(live.micDb[k]-live.refOffset),delta:live.mag[k]};if(prev){ctx.beginPath();ctx.moveTo(prev.x,prev.ref);ctx.lineTo(p.x,p.ref);ctx.lineTo(p.x,p.mic);ctx.lineTo(prev.x,prev.mic);ctx.closePath();ctx.fillStyle=p.delta>=0?'rgba(239,82,104,.15)':'rgba(51,198,222,.15)';ctx.fill();}prev=p;}
  const drawInput=(field,color,width,dash=[])=>{ctx.beginPath();let pen=false;for(let px=0;px<=W;px+=2){const f=freqForX(px),k=Math.min(live.mag.length-1,Math.max(1,Math.round(f/live.sr*TF_FFT_N)));if(live.coh[k]<tfCohGate){pen=false;continue;}const y=inputY(live[field][k]-live.refOffset);pen?ctx.lineTo(px,y):ctx.moveTo(px,y);pen=true;}ctx.setLineDash(dash);ctx.strokeStyle=color;ctx.lineWidth=width;ctx.lineJoin='round';ctx.stroke();ctx.setLineDash([]);};
  drawInput('refDb','#f59e0b',1.8,[6,4]);drawInput('micDb','#38bdf8',2.5);
  // Dense deviation columns expose narrow peaks, cancellations and comb filtering at field resolution.
  const zeroY=deltaY(0);ctx.beginPath();let pen=false;
  const deviationBars=TF_DELTA_COLORS.map(()=>new Path2D());
  for(let px=0;px<=W;px+=2){const f=freqForX(px),k=Math.min(live.mag.length-1,Math.max(1,Math.round(f/live.sr*TF_FFT_N))),c=live.coh[k];if(c<tfCohGate){pen=false;continue;}const db=tfNormalizedMagnitude(live,k),y=deltaY(db),path=deviationBars[tfDeltaBucket(db)];path.moveTo(px,zeroY);path.lineTo(px,y);}
  ctx.save();ctx.globalAlpha=.30;ctx.lineWidth=1.3;deviationBars.forEach((path,i)=>{ctx.strokeStyle=TF_DELTA_COLORS[i];ctx.stroke(path);});ctx.restore();
  ctx.beginPath();pen=false;for(let px=0;px<=W;px+=2){const f=freqForX(px),k=Math.min(live.mag.length-1,Math.max(1,Math.round(f/live.sr*TF_FFT_N)));if(live.coh[k]<tfCohGate){pen=false;continue;}const y=deltaY(tfNormalizedMagnitude(live,k));pen?ctx.lineTo(px,y):ctx.moveTo(px,y);pen=true;}ctx.strokeStyle='#8fb6c2';ctx.globalAlpha=.42;ctx.lineWidth=1;ctx.lineJoin='round';ctx.stroke();ctx.globalAlpha=1;
  if(working){ctx.beginPath();pen=false;for(let px=0;px<=W;px+=2){const f=freqForX(px),k=Math.min(working.mag.length-1,Math.max(1,Math.round(f/working.sr*TF_FFT_N)));if(working.coh[k]<tfCohGate){pen=false;continue;}const y=deltaY(tfNormalizedMagnitude(working,k));pen?ctx.lineTo(px,y):ctx.moveTo(px,y);pen=true;}ctx.strokeStyle='#00d5ff';ctx.lineWidth=2.8;ctx.shadowColor='rgba(82,217,255,.30)';ctx.shadowBlur=5;ctx.stroke();ctx.shadowBlur=0;}
  tfTraces.filter(t=>t.type!=='rta'&&t.visible!==false).forEach(t=>{ctx.beginPath();let p=false;for(let px=0;px<=W;px+=3){const f=freqForX(px),k=Math.min(t.mag.length-1,Math.max(1,Math.round(f/t.sr*TF_FFT_N)));if((t.coh?.[k]||0)<tfCohGate){p=false;continue;}const y=deltaY(t.mag[k]-t.offset);p?ctx.lineTo(px,y):ctx.moveTo(px,y);p=true;}ctx.strokeStyle=t.color;ctx.globalAlpha=.62;ctx.lineWidth=1.2;ctx.stroke();ctx.globalAlpha=1;});
  ctx.fillStyle=sunMode?'#172b38':'#d9e8ed';ctx.font="700 10px Arial";ctx.fillText('TOP · INPUTS — REF (source) vs MIC (system)',8,14);ctx.fillText('BOTTOM · SYSTEM RESPONSE — MIC − REF · 0 dB = NO CHANGE',8,deltaTop-9);
  ctx.fillStyle='#f59e0b';ctx.fillText('┈┈ REF 2 · MIXER',130,14);ctx.fillStyle='#38bdf8';ctx.fillText('━ MIC 1 · SYSTEM',260,14);ctx.fillStyle='#8fb6c2';ctx.fillText('━ LIVE',410,14);ctx.fillStyle='#00d5ff';ctx.fillText('━ WORKING AVG',470,14);
  const trustworthy=!!(tfDelayReady&&tfWorkflowVerified&&(!live.confidence||live.confidence.label!=='LOW'));
  tfDrawTrustGuide(W,plotH,trustworthy,live.confidence?.reason==='Low coherence'?'Next: improve REF/SNR, run Delay Sync, then Verify.':null);
  ctx.restore();
}

function tfCleanCanvas(W,H,xForFreq){
 ctx.clearRect(0,0,W,H);ctx.fillStyle=sunMode?'#f8fafc':'#04141e';ctx.fillRect(0,0,W,H);
 ctx.strokeStyle=sunMode?'#cbdce5':'#183846';ctx.lineWidth=1;
 for(const f of [20,31.5,50,100,200,500,1000,2000,5000,10000,20000]){const x=xForFreq(f);if(x<0||x>W)continue;ctx.beginPath();ctx.moveTo(x,60);ctx.lineTo(x,H-24);ctx.stroke();}
}
function tfCleanCursor(W,H,s){
 if(cursorX==null||cursorX<0||cursorX>W)return;
 const hz=freqForX(cursorX),k=Math.min(s.mag.length-1,Math.max(1,Math.round(hz/s.sr*TF_FFT_N))),coh=s.coh[k]||0;
 const values=[(hz>=1000?(hz/1000).toFixed(2)+' kHz':hz.toFixed(1)+' Hz'),coh>=tfCohGate?'Magnitude '+tfNormalizedMagnitude(s,k).toFixed(1)+' dB':'Magnitude · below coherence gate',tfDelayReady&&coh>=tfCohGate?'Phase (wrapped) '+((s.ph[k]||0)*180/Math.PI).toFixed(1)+'°':'Phase · below coherence gate','Coherence '+coh.toFixed(2)];
 ctx.save();ctx.font='11px Arial';ctx.textAlign='left';ctx.setLineDash([3,4]);ctx.strokeStyle=sunMode?'#678492':'#9bb6c5';ctx.beginPath();ctx.moveTo(cursorX,60);ctx.lineTo(cursorX,H-24);ctx.stroke();ctx.setLineDash([]);
 const width=Math.max(...values.map(v=>ctx.measureText(v).width))+20,x=Math.max(2,Math.min(W-width-2,cursorX+10));ctx.fillStyle=sunMode?'#fff':'#0d2936';ctx.fillRect(x,68,width,76);ctx.strokeStyle='#18daf4';ctx.strokeRect(x,68,width,76);ctx.fillStyle=sunMode?'#456373':'#c9e4ef';values.forEach((v,i)=>ctx.fillText(v,x+10,86+i*16));ctx.restore();
}

// V5.5.56 — one full-canvas TF quantity at a time.
function tfPrepareSelectedView(){
  const liveSignal=tfHasReferenceSignal(),live=liveSignal?tfCurrentSnapshot():tfWorkingAverage;if(!live)return null;
  const working=liveSignal?updateTfWorkingAverage(live):tfWorkingAverage;
  if(!liveSignal){const stableHeld=!!(working&&tfAverageFrames>=18&&working.confidence?.label==='HIGH');syncTfAverageUi(stableHeld?'stable':'paused',stableHeld?'HELD · STABLE':'HELD · UNVERIFIED');syncTfFieldGuide(stableHeld?'4':"Check",stableHeld?"The verified result was saved on the screen":"Unverified result saved",stableHeld?"You can check and click Capture":"Play signal again, complete verification and wait for Stable",stableHeld);}
  const snap=working||live;tfDisplaySnapshot=snap;
  const verified=!!(tfDelayReady&&tfWorkflowVerified&&working&&tfAverageFrames>=18&&working.confidence?.label==='HIGH');
  return {snap,liveSignal,verified};
}
function tfViewHeader(label,detail,color){
  ctx.save();ctx.direction='ltr';ctx.textAlign='left';ctx.font="800 11px Arial";ctx.fillStyle=color;ctx.fillText(label,12,16,cv.clientWidth*.42);ctx.font="9px Arial";ctx.fillStyle=sunMode?'#526776':'#91a4b1';ctx.fillText(detail,12,32,cv.clientWidth*.42);ctx.restore();
}
function tfDrawSelectedMagnitude(W,plotH,xForFreq){
  const frame=tfPrepareSelectedView();if(!frame)return false;const s=frame.snap,top=60,bottom=plotH-24,y=db=>top+(18-Math.max(-18,Math.min(18,db)))/36*(bottom-top),zero=y(0);
  ctx.save();tfCleanCanvas(W,plotH,xForFreq);ctx.direction='ltr';ctx.textAlign='left';ctx.font="10px Arial";
  [18,12,6,0,-6,-12,-18].forEach(db=>{const yy=y(db);ctx.strokeStyle=db===0?'rgba(226,236,241,.62)':'rgba(120,145,160,.15)';ctx.lineWidth=db===0?1.5:1;ctx.beginPath();ctx.moveTo(0,yy);ctx.lineTo(W,yy);ctx.stroke();ctx.fillStyle=sunMode?'#526776':'#81939f';ctx.fillText((db>0?'+':'')+db+' dB',5,yy-3);});
  ctx.beginPath();let pen=false;
  for(let px=0;px<=W;px+=2){const f=freqForX(px),k=Math.min(s.mag.length-1,Math.max(1,Math.round(f/s.sr*TF_FFT_N)));if((s.coh[k]||0)<tfCohGate){pen=false;continue;}const yy=y(tfNormalizedMagnitude(s,k));pen?ctx.lineTo(px,yy):ctx.moveTo(px,yy);pen=true;}
  ctx.strokeStyle=sunMode?'#0087b1':'#18daf4';ctx.lineWidth=2;ctx.lineJoin='round';ctx.stroke();
  tfTraces.filter(t=>t.type==='tf'&&t.visible!==false).forEach(t=>{ctx.beginPath();let p=false;for(let px=0;px<=W;px+=3){const f=freqForX(px),k=Math.min(t.mag.length-1,Math.max(1,Math.round(f/t.sr*TF_FFT_N)));if((t.coh?.[k]||0)<tfCohGate){p=false;continue;}const yy=y(tfNormalizedMagnitude(t,k));p?ctx.lineTo(px,yy):ctx.moveTo(px,yy);p=true;}ctx.strokeStyle=t.color;ctx.globalAlpha=.62;ctx.lineWidth=1.2;ctx.stroke();ctx.globalAlpha=1;});
  tfViewHeader('MAGNITUDE · RELATIVE RESPONSE','Normalized 0 dB · above = relative rise · below = relative dip','#00d5ff');tfDrawTrustGuide(W,plotH,frame.verified,s.confidence?.reason);tfCleanCursor(W,plotH,s);ctx.restore();return true;
}
function tfPhasePlotPoints(s,W,{unwrap=false,gateOn=true,zeroAtCursor=false,cursorHz=Number(window.tfPhaseCursorHz)||1000}={},frequencyAtX=freqForX){
 const points=[];let pen=false,have=false,prevRaw=0,cum=0,prevDeg=0;
 const k0=Math.min(s.ph.length-1,Math.max(1,Math.round(cursorHz/s.sr*TF_FFT_N))),zero=zeroAtCursor?(s.ph[k0]||0)*180/Math.PI:0;
 if(zeroAtCursor&&(s.coh[k0]||0)<tfCohGate)return points;
 for(let x=0;x<=W;x+=2){const k=Math.min(s.ph.length-1,Math.max(1,Math.round(frequencyAtX(x)/s.sr*TF_FFT_N))),raw=s.ph[k];
  if(!Number.isFinite(raw)||(gateOn&&(s.coh[k]||0)<tfCohGate)){pen=false;have=false;continue;}
  let phase=raw;if(unwrap){if(have){let delta=raw-prevRaw;while(delta>Math.PI)delta-=2*Math.PI;while(delta<-Math.PI)delta+=2*Math.PI;cum+=delta}else cum=raw;phase=cum;prevRaw=raw;have=true;}
  let deg=phase*180/Math.PI-zero;if(!unwrap){while(deg>180)deg-=360;while(deg<-180)deg+=360;}
  const start=!pen||(!unwrap&&Math.abs(deg-prevDeg)>180);points.push({x,deg,start});prevDeg=deg;pen=true;
 }
 return points;
}

function tfDrawSelectedPhase(W,plotH,xForFreq){
  const frame=tfPrepareSelectedView();if(!frame)return false;const s=frame.snap,unwrap=!!window.tfPhaseUnwrap,gateOn=window.tfPhaseGateEnabled!==false,limit=unwrap?720:180,top=60,bottom=plotH-24,y=deg=>top+(limit-Math.max(-limit,Math.min(limit,deg)))/(limit*2)*(bottom-top);
  ctx.save();tfCleanCanvas(W,plotH,xForFreq);ctx.direction='ltr';ctx.textAlign='left';ctx.font="10px Arial";
  const labels=unwrap?[-720,-360,0,360,720]:[-180,-90,0,90,180];labels.forEach(d=>{const yy=y(d);ctx.strokeStyle=d===0?'rgba(80,230,140,.38)':'rgba(120,145,160,.15)';ctx.lineWidth=d===0?1.4:1;ctx.beginPath();ctx.moveTo(0,yy);ctx.lineTo(W,yy);ctx.stroke();ctx.fillStyle=sunMode?'#526776':'#81939f';ctx.fillText((d>0?'+':'')+d+'°',5,yy-3);});
  const points=tfDelayReady?tfPhasePlotPoints(s,W,{unwrap,gateOn,zeroAtCursor:!!window.tfPhaseZeroAtCursor}):[];
  if(!points.length){ctx.fillStyle=sunMode?'#786237':'#e5bf76';ctx.font='13px Arial';ctx.fillText(!tfDelayReady?'Sync TF first · keep the same signal playing through MIC and REF':'No reliable phase · improve MIC signal and check coherence',16,top+40,W-32);}
  ctx.beginPath();for(const p of points){const yy=y(p.deg);p.start?ctx.moveTo(p.x,yy):ctx.lineTo(p.x,yy);}ctx.strokeStyle=gateOn?(sunMode?'#008b59':'#00f590'):'#e5b758';ctx.lineWidth=2;ctx.lineJoin='round';ctx.stroke();
  const hz=Number(window.tfPhaseCursorHz)||1000,k=Math.min(s.ph.length-1,Math.max(1,Math.round(hz/s.sr*TF_FFT_N))),cx=xForFreq(hz),coh=s.coh[k]||0,deg=(s.ph[k]||0)*180/Math.PI,cy=y(window.tfPhaseZeroAtCursor?0:deg);ctx.setLineDash([4,4]);ctx.strokeStyle='rgba(255,255,255,.55)';ctx.beginPath();ctx.moveTo(cx,top);ctx.lineTo(cx,bottom);ctx.stroke();ctx.setLineDash([]);if(tfDelayReady&&coh>=tfCohGate){ctx.beginPath();ctx.arc(cx,cy,5,0,Math.PI*2);ctx.fillStyle=coh>=tfCohGate?'#00f590':'#ff6474';ctx.fill();ctx.strokeStyle=sunMode?'#fff':'#07151c';ctx.lineWidth=2;ctx.stroke();}
  tfViewHeader('PHASE','cursor '+(hz>=1000?(hz/1000).toFixed(2)+' kHz':Math.round(hz)+' Hz')+' · '+(gateOn?'coherence gate on':'DIAGNOSTIC · includes unreliable data'),sunMode?'#008b59':'#00f590');tfDrawTrustGuide(W,plotH,frame.verified,s.confidence?.reason);tfCleanCursor(W,plotH,s);ctx.restore();return true;
}
function tfDrawSelectedCoherence(W,plotH,xForFreq){
  const frame=tfPrepareSelectedView();if(!frame)return false;const s=frame.snap,top=60,bottom=plotH-24,y=v=>bottom-Math.max(0,Math.min(1,v))*(bottom-top);
  ctx.save();tfCleanCanvas(W,plotH,xForFreq);ctx.direction='ltr';ctx.textAlign='left';ctx.font="10px Arial";[0,.25,.5,.75,1].forEach(v=>{const yy=y(v);ctx.strokeStyle='rgba(120,145,160,.15)';ctx.beginPath();ctx.moveTo(0,yy);ctx.lineTo(W,yy);ctx.stroke();ctx.fillStyle=sunMode?'#526776':'#81939f';ctx.fillText(v.toFixed(2),5,yy-3);});const gy=y(tfCohGate);ctx.setLineDash([6,4]);ctx.strokeStyle='#f5b942';ctx.lineWidth=1.3;ctx.beginPath();ctx.moveTo(0,gy);ctx.lineTo(W,gy);ctx.stroke();ctx.setLineDash([]);ctx.fillStyle='#f5b942';ctx.fillText('GATE '+tfCohGate.toFixed(2),W-72,gy-5);
  ctx.beginPath();for(let px=0;px<=W;px+=2){const f=freqForX(px),k=Math.min(s.coh.length-1,Math.max(1,Math.round(f/s.sr*TF_FFT_N))),yy=y(s.coh[k]||0);px?ctx.lineTo(px,yy):ctx.moveTo(px,yy);}ctx.strokeStyle=sunMode?'#008b59':'#00f590';ctx.lineWidth=2;ctx.lineJoin='round';ctx.stroke();
  const hz=Number(window.tfPhaseCursorHz)||1000,k=Math.min(s.coh.length-1,Math.max(1,Math.round(hz/s.sr*TF_FFT_N))),cx=xForFreq(hz),cv=s.coh[k]||0,cy=y(cv);ctx.setLineDash([4,4]);ctx.strokeStyle='rgba(255,255,255,.5)';ctx.beginPath();ctx.moveTo(cx,top);ctx.lineTo(cx,bottom);ctx.stroke();ctx.setLineDash([]);ctx.beginPath();ctx.arc(cx,cy,5,0,Math.PI*2);ctx.fillStyle=cv>=tfCohGate?'#00f590':'#ff6474';ctx.fill();ctx.strokeStyle=sunMode?'#fff':'#07151c';ctx.lineWidth=2;ctx.stroke();
  tfViewHeader('COHERENCE','1.00 = reliable · below gate = do not tune',sunMode?'#008b59':'#00f590');tfDrawTrustGuide(W,plotH,frame.verified,s.confidence?.reason);tfCleanCursor(W,plotH,s);ctx.restore();return true;
}
function tfDrawSelectedView(W,plotH,nyquist,xForFreq){
  if(tfViewMode==='phase')return tfDrawSelectedPhase(W,plotH,xForFreq);
  if(tfViewMode==='coherence')return tfDrawSelectedCoherence(W,plotH,xForFreq);
  return tfDrawSelectedMagnitude(W,plotH,xForFreq);
}

// Both input-spectrum views use the same continuously updated, calibrated bands.
function tfDrawDualLiveView(W,plotH,nyquist){
  return drawDualInputRta(W,plotH,nyquist,true);
}
function drawDualInputRta(W,plotH,nyquist,tfFallback=false){
  if(!floatData?.length||!rtaVisualDb.length)return false;
  const top=0,height=plotH,yForDb=db=>height*(1-norm(db));
  const bandPoints=values=>values.map((db,i)=>({x:(i+.5)*W/BANDS,y:yForDb(db)}));
  const mic=bandPoints(rtaVisualDb),ref=refChannel>=0?bandPoints(rtaRefVisualDb):[];
  ctx.save();ctx.strokeStyle=sunMode?'rgba(82,102,116,.18)':'rgba(120,145,160,.15)';ctx.lineWidth=1;
  for(let db=Math.ceil(floorDb/10)*10;db<=ceilDb;db+=10){const y=yForDb(db);ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(W,y);ctx.stroke();}ctx.restore();
  const fill=(pts,color,alpha)=>{if(!pts.length)return;ctx.beginPath();ctx.moveTo(0,plotH);pts.forEach(p=>ctx.lineTo(p.x,p.y));ctx.lineTo(W,plotH);ctx.closePath();ctx.globalAlpha=alpha;ctx.fillStyle=color;ctx.fill();ctx.globalAlpha=1;};
  const stroke=(pts,color)=>{if(!pts.length)return;ctx.beginPath();pts.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.strokeStyle=color;ctx.lineWidth=2.1;ctx.lineJoin='round';ctx.stroke();};
  fill(ref,'#ff2850',.48);fill(mic,'#008dff',.65);stroke(ref,'#ff4d5e');stroke(mic,'#45a5ff');
  ctx.save();ctx.direction='ltr';ctx.textAlign='left';ctx.font="700 10px Arial";
  ctx.fillStyle='#45a5ff';ctx.fillText('MIC '+(measChannel+1),12,106);
  ctx.fillStyle='#ff4d5e';ctx.fillText(refChannel<0?'REF · None':'REF '+(refChannel+1),90,106);
  ctx.fillStyle=sunMode?'#526674':'#94a8b3';ctx.fillText('1/'+curBpo+' octave · dBFS'+(micCal?' · Mic calibration applied':''),190,106,W-202);
  // Explicit dBFS ticks use the identical vertical scale in both spectrum views.
  for(let db=Math.ceil(floorDb/10)*10;db<=ceilDb;db+=10){const y=yForDb(db);ctx.fillText(db+' dBFS',5,Math.max(top+10,Math.min(plotH-12,y-3)));}
  const reason=refChannel<0?'Reference not assigned · choose REF in Audio settings':'Reference has no signal · check routing and input level';
  if(tfFallback){
    ctx.font="800 12px Arial";ctx.fillStyle=sunMode?'#172b38':'#d9e8ed';ctx.fillText('SPECTRUM ONLY · TF unavailable',12,60,W-24);
    ctx.font="10px Arial";ctx.fillStyle=sunMode?'#7b6847':'#b5a17c';ctx.fillText(reason,12,80,W-24);
  }else{
    ctx.font="800 12px Arial";ctx.fillStyle=sunMode?'#172b38':'#d9e8ed';ctx.fillText('INPUT SPECTRUM · MIC / REF',12,60,W-24);
    if(!tfHasReferenceSignal()){ctx.font="10px Arial";ctx.fillStyle=sunMode?'#7b6847':'#b5a17c';ctx.fillText(reason,12,80,W-24);}
  }
  ctx.restore();return true;
}

function detectComb(){
  if(!floatData || !audioCtx) return null;
  const bins=floatData.length, nyq=audioCtx.sampleRate/2;
  const loF=200, hiF=8000, M=600;
  const grid=new Float64Array(M);
  for(let i=0;i<M;i++){ const f=loF+(hiF-loF)*i/(M-1); const b=Math.round(f/nyq*bins); grid[i]=floatData[Math.max(0,Math.min(bins-1,b))]; }
  const W=25, rip=new Float64Array(M);
  for(let i=0;i<M;i++){ let s=0,c=0; for(let j=-W;j<=W;j++){const k=i+j; if(k>=0&&k<M){s+=grid[k];c++;}} rip[i]=grid[i]-s/c; }
  let mean=0; for(let i=0;i<M;i++) mean+=rip[i]; mean/=M; for(let i=0;i<M;i++) rip[i]-=mean;
  let norm=0; for(let i=0;i<M;i++) norm+=rip[i]*rip[i];
  if(norm<1e-9) return null;
  let best={lag:0,val:0};
  for(let lag=4;lag<M/2;lag++){ let s=0; for(let i=0;i<M-lag;i++) s+=rip[i]*rip[i+lag]; const v=s/norm; if(v>best.val) best={lag,val:v}; }
  const dfPerPoint=(hiF-loF)/(M-1);
  const spacingHz=best.lag*dfPerPoint;
  const delayMs=spacingHz>0?1000/spacingHz:0;
  let depth=0; for(let i=0;i<M;i++) depth+=rip[i]*rip[i]; depth=Math.sqrt(depth/M)*2;
  const inRange = delayMs>=1.4 && delayMs<=6.5;
  return {spacingHz, delayMs, strength:best.val, depth, inRange};
}
function runCombCheck(resultId){
  const el=document.getElementById(resultId||'combResult'); if(!el) return;
  el.style.display='block';
  const r=detectComb();
  if(!r){ el.innerHTML="<span style=\"color:var(--dim)\">Insufficient signal. Play pink noise and try again.</span>"; return; }
  const detected = r.strength>0.28 && r.depth>1.5;
  if(detected && r.inRange){
    const dist=r.delayMs/1000*343;
    el.innerHTML="⚠ <b style=\"color:var(--warn)\">Comb filtering detected</b><br>"+
      "<span style=\"font-size:11px;color:var(--dim)\">interval ~"+Math.round(r.spacingHz)+"Hz → time difference ~"+r.delayMs.toFixed(2)+'ms (~'+dist.toFixed(2)+"m).<br>"+
      "Possible source: reflection from wall/floor or two misaligned speakers.</span>";
  } else if(detected){
    el.innerHTML="⚠ <b style=\"color:var(--warn)\">Ripples detected in the response</b><br>"+
      "<span style=\"font-size:11px;color:var(--dim)\">The time difference is outside the range that can be reliably measured here (1.5–6ms).<br>"+
      "To measure an exact time difference use the delay tool.</span>";
  } else {
    el.innerHTML="<b style=\"color:#39d98a\">✓ No significant cancellation detected</b><br><span style=\"font-size:11px;color:var(--dim)\">The response is relatively smooth.</span>";
  }
}
function updateTfLevels(){
  if(!floatDataRef || !analyserRef) return;
  analyser.getFloatTimeDomainData(timeData);
  if(!timeDataRef || timeDataRef.length!==analyserRef.fftSize) timeDataRef=new Float32Array(analyserRef.fftSize);
  analyserRef.getFloatTimeDomainData(timeDataRef);
  setGainEl(document.getElementById('tfMicFill'), document.getElementById('tfMicDb'), levelDb(timeData,2048));
  setGainEl(document.getElementById('tfRefFill'), document.getElementById('tfRefDb'), levelDb(timeDataRef,2048));
  document.getElementById('tfL1').textContent = tfSwap?"Input 1 → REF":"Input 1 → MIC";
  document.getElementById('tfL2').textContent = tfSwap?"Input 2 → MIC":"Input 2 → REF";
  
  const N=1024, maxLag=Math.min(4800, timeDataRef.length-N-1);
  const oa=timeData.length-N;
  let bestAbs=0, r=0, bestLag=0, bestVa=0, bestVb=0;
  let _cVa=0, _cVb=0;
  const corrAt=(ob)=>{
    let sa=0,sb=0,saa=0,sbb=0,sab=0;
    for(let i=0;i<N;i++){ const x=timeData[oa+i], y=timeDataRef[ob+i]; sa+=x;sb+=y;saa+=x*x;sbb+=y*y;sab+=x*y; }
    const cov=sab-sa*sb/N, va=saa-sa*sa/N, vb=sbb-sb*sb/N, den=Math.sqrt(va*vb);
    _cVa=va; _cVb=vb;
    return den>1e-9 ? cov/den : 0;
  };
  for(let lag=0; lag<=maxLag; lag+=4){
    const ob=timeDataRef.length-N-lag; if(ob<0) break;
    const c=corrAt(ob); if(Math.abs(c)>bestAbs){ bestAbs=Math.abs(c); r=c; bestLag=lag; bestVa=_cVa; bestVb=_cVb; }
  }
  for(let lag=Math.max(0,bestLag-6); lag<=Math.min(maxLag,bestLag+6); lag++){
    const ob=timeDataRef.length-N-lag; if(ob<0) continue;
    const c=corrAt(ob); if(Math.abs(c)>bestAbs){ bestAbs=Math.abs(c); r=c; bestVa=_cVa; bestVb=_cVb; }
  }
  _tfCorr += ((r||0)-_tfCorr)*0.15;
  const fill=document.getElementById('tfCorrFill'), marker=document.getElementById('tfCorrMarker'), val=document.getElementById('tfCorrVal'), tip=document.getElementById('tfCorrTip');
  if(fill){
    const w=Math.abs(_tfCorr)*50;
    fill.style.width=w+'%';
    if(_tfCorr>=0){ fill.style.left='50%'; fill.style.right='auto'; } else { fill.style.right='50%'; fill.style.left='auto'; }
    const col=_tfCorr>0.4?'#39d98a':_tfCorr<-0.2?'var(--hot)':'var(--warn)';
    fill.style.background=col;
    if(marker) marker.style.left=((_tfCorr+1)*50)+'%';
    if(val){ val.textContent=(_tfCorr>=0?'+':'')+_tfCorr.toFixed(2); val.style.color=col; }
    if(tip){
      tip.style.color=col;
      tip.textContent = bestVa<1e-6||bestVb<1e-6 ? "There is not enough signal on both channels" : _tfCorr<-0.2?"⚠ Possible inverted polarity" : _tfCorr>0.75?"Excellent · Strong match" : _tfCorr>0.4?"Good · Signal match" : "Weak match";
    }
  }
}
function tfMeasure(sourceKind='external'){
  if(!running||!analyserRef){ alert("Turn on a microphone with a sound card (stereo input)."); return; }
  if(!tfDelayReady||!tfWorkflowVerified){ alert("First complete TF sync and verification."); return; }
  if(measureBusy()){ alert("Another measurement is active - wait for it to end."); return; }
  unfreezeForMeasure();
  const bins=floatData.length;
  tfPxx.fill(0);tfPyy.fill(0);tfPxyRe.fill(0);tfPxyIm.fill(0);
  tfMic=new Float64Array(bins); tfRef=new Float64Array(bins); tfFrames=0; tfState='measuring';
  tfSweepAcquiring=isSweepSource(sourceKind);
  const btn=document.getElementById('tfMeasBtn'); btn.textContent="Measuring EQ…"; btn.style.opacity=.5;
  syncTfWorkflowUi();
  tfMeasureTimer=setTimeout(()=>{
    tfMeasureTimer=null;if(!running||!audioCtx){tfState='idle';tfSweepAcquiring=false;syncTfWorkflowUi();return;}
    tfState='idle'; btn.textContent="3b · Measure EQ again"; btn.style.opacity=1;
    tfSweepAcquiring=false;
    tfCompute();
    syncTfWorkflowUi();
  },6000);
}
function tfBandCoherence(fc,halfWidthRatio,sr){
  const lo=fc/halfWidthRatio,hi=fc*halfWidthRatio,n=tfPxx.length;
  const first=Math.max(1,Math.floor(lo/sr*TF_FFT_N)),last=Math.min(n-1,Math.ceil(hi/sr*TF_FFT_N));
  let weighted=0,weight=0;
  for(let k=first;k<=last;k++){
    const w=tfPxx[k]*tfPyy[k];if(w<=1e-20)continue;
    weighted+=tfPxyRe[k]*tfPxyRe[k]+tfPxyIm[k]*tfPxyIm[k];weight+=w;
  }
  return Math.max(0,Math.min(1,weighted/(weight+1e-20)));
}
function tfCompute(){
  if(!tfFrames){ return; }
  const bins=tfMic.length, nyq=audioCtx.sampleRate/2, R6=Math.pow(2,1/6);
  const H=[], refB=[],coh=[]; let refMax=-999;
  for(let k=0;k<GEQ.length;k++){
    const fc=GEQ[k];
    const pm=binOverlapLinearPower(tfMic,fc/R6,fc*R6,nyq,tfFrames);
    const pr=binOverlapLinearPower(tfRef,fc/R6,fc*R6,nyq,tfFrames);
    const micDb=10*Math.log10(pm+1e-12);
    refB[k]=10*Math.log10(pr+1e-12);
    H[k]=micDb-refB[k];
    coh[k]=tfBandCoherence(fc,R6,audioCtx.sampleRate);
    refMax=Math.max(refMax,refB[k]);
  }
  if(micCal){ for(let k=0;k<GEQ.length;k++) H[k]-=micCalAt(GEQ[k]); }
  const rel=GEQ.map((f,k)=> refB[k]>refMax-25 && coh[k]>=tfCohGate && f>=eqMinFreq && f<=eqMaxFreq);
  const on=rel.filter(Boolean).length;
  const corr=buildCorr(H, rel);
  tfResult={corr,H,rel,coh};
  document.getElementById('tfInfo').textContent = on? "Only bands that passed both Reference and Coherence thresholds are shown "+tfCohGate.toFixed(2)+'.' :
    "No reliable bands — check Reference, TF sync, coherence or channel switching.";
  renderTFList();
}

function renderTFList(){
  const box = document.getElementById('tfGeqList');
  const cv2 = document.getElementById('tfCanvas');
  if(!tfResult){
    box.innerHTML="<div class=\"sub\" style=\"padding:9px 10px;border:1px solid var(--line);border-radius:4px;background:var(--panel-2)\">No TF result yet. Phase, Coh, Delay and target curve can be adjusted here; For a full response result, make sure channel 2 receives Reference and press \"Measure EQ\".</div>";
    cv2.style.display = 'none';
    return;
  }
  
  showGeqDock("Two-channel EQ correction");
  drawGEQ(document.getElementById('eqCurveCanvas'), GEQ, tfResult.corr);
  cv2.style.display='none';
  eqCurveData = { freqs: GEQ.slice(), corr: tfResult.corr.slice() };

  if(tfMode==='param'){
    const head="<div class=\"sub\" style=\"margin-bottom:6px;color:var(--text);font-weight:600;\">Parametric EQ · 6 Bands optimization (Target "+(targetMode==='house'?'House':"Flat")+'):</div>';
    box.innerHTML = head + corrParamHtml(tfResult.corr);
    return;
  }
  const head="<div class=\"sub\" style=\"margin-bottom:6px; color:var(--text); font-weight:600;\">Correction values ​​for graphic-EQ (31 bands):</div>";
  box.innerHTML = head + corrGridHtml(tfResult.corr, tfResult.rel);
}

function tfExportCsv(){
  if(!tfResult){ alert("Take a measurement first."); return; }
  let rows='freq_hz,geq_correction_db,measured_db\n';
  GEQ.forEach((f,k)=> rows+=f+','+(tfResult.corr[k]==null?'':tfResult.corr[k].toFixed(1))+','+tfResult.H[k].toFixed(1)+'\n');
  download('tf_geq_'+stamp()+'.csv', URL.createObjectURL(new Blob([rows],{type:'text/csv'})));
}

const dlyPanel=document.getElementById('dlyPanel');
safeOn('dlyBtn', 'click',()=>{
  showModal(dlyPanel);
  if(running && !workletReady){
    const st=document.getElementById('dlyStatus');
    if(st){ st.innerHTML="<span style=\"color:var(--warn)\">⚠ Recording engine not loaded — delay measurement will not work. Open the site via server/HTTPS (not as a local file).</span>"; }
  }
});
safeOn('dlyClose', 'click',closeModals);
function resetDelay(){
  dlyState='idle';
  dlyLastPathResult=null;dlyLastSpeakerResult=null;
  dlySpeakers.forEach((s,i)=>{ s.ms=null;s.confidence=0;s.spreadMs=null;s.name=dlyName(i); });
  dlyAnchor=0;
  resetDistanceCalibration();
  const st=document.getElementById('dlyStatus'); if(st){delete st.dataset.delayResult;st.textContent='—';}
  renderDlySpk();
}
safeOn('dlyReset', 'click',resetDelay);
safeOn('dlyMeasBtn', 'click',()=>pickSource(measureDelay,3800,DELAY_SOURCE_OPTIONS));

function syncDelayRangeUi(){
  document.querySelectorAll('[data-delay-range] button').forEach(b=>b.classList.toggle('on',Number(b.dataset.ms)===delaySearchMs));
}
document.querySelectorAll('[data-delay-range] button').forEach(b=>b.addEventListener('click',function(){
  delaySearchMs=Math.max(20,Math.min(100,Number(this.dataset.ms)||50));
  syncDelayRangeUi();
}));
syncDelayRangeUi();

function delayMsToMeters(ms){ return Number(ms)*343/1000; }
function validateDistanceCalibration(pathMs,knownM,toleranceMs=.25){
  const path=Number(pathMs),known=Number(knownM),tolerance=Math.max(0,Number(toleranceMs)||0);
  if(!Number.isFinite(path)||path<0||!Number.isFinite(known)||known<=0){
    return {ok:false,reason:"The calibration data is incorrect"};
  }
  const acousticMs=known/343*1000;
  const rawOffsetMs=path-acousticMs;
  const measuredMaxM=delayMsToMeters(path);
  if(rawOffsetMs < -tolerance){
    return {ok:false,reason:"The entered distance exceeds the distance allowed by the measured arrival time",pathMs:path,knownM:known,acousticMs,rawOffsetMs,measuredMaxM};
  }
  return {ok:true,pathMs:path,knownM:known,acousticMs,rawOffsetMs,offsetMs:Math.max(0,rawOffsetMs),measuredMaxM,clamped:rawOffsetMs<0};
}
function calibratedDistanceMeters(pathMs,offsetMs){
  if(pathMs==null||pathMs===''||offsetMs==null||offsetMs==='')return null;
  if(!Number.isFinite(Number(pathMs))||!Number.isFinite(Number(offsetMs)))return null;
  if(Number(offsetMs)<0)return null;
  return Math.max(0,delayMsToMeters(Number(pathMs)-Number(offsetMs)));
}
function delayDisplayValue(pathMs,unit,offsetMs){
  if(unit==='m'){
    const distance=calibratedDistanceMeters(pathMs,offsetMs);
    return distance==null?null:{value:distance,unit:'m'};
  }
  const value=Number(pathMs);
  return Number.isFinite(value)?{value,unit:'ms'}:null;
}
function updateDlyUnitUi(){
  document.querySelectorAll('#dlyUnitSeg button').forEach(b=>b.classList.toggle('on',b.dataset.unit===dlyDisplayUnit));
  const cal=document.getElementById('dlyDistanceCal');
  if(cal){cal.classList.toggle('show',dlyDisplayUnit==='m');cal.classList.toggle('calibrated',Number.isFinite(dlyDistanceOffsetMs));cal.classList.toggle('invalid',!!dlyDistanceCalError);}
  const state=document.getElementById('dlyDistanceCalState');
  if(state){
    state.innerHTML=Number.isFinite(dlyDistanceOffsetMs)
      ? "<span style=\"color:#42d57b\">✓ Calibrated</span>· Reference distance "+dlyDistanceKnownM.toFixed(1)+"m · System offset "+dlyDistanceOffsetMs.toFixed(2)+'ms'
      : dlyDistanceCalError
        ? "<span style=\"color:var(--hot)\">✕ Calibration rejected</span>· "+dlyDistanceCalError
        : "For a real distance you need to calibrate once against a known distance.";
  }
  const info=document.getElementById('dlyInfo');
  if(info)info.textContent=dlyDisplayUnit==='m'
    ? (Number.isFinite(dlyDistanceOffsetMs)?"Approximate distance after subtracting system time. Replacing a speaker, DSP, routing or card requires recalibration.":dlyDistanceCalError?"The calibration is not saved. Correct the known distance and remeasure.":"Place the microphone at a measured distance from the speaker and calibrate before displaying meters.")
    : "Absolute time includes the entire measurement chain and is not physical distance. Use only Δ relative to the anchor for speaker alignment.";
  if(typeof renderDlySpk==='function')renderDlySpk();
}
function resetDistanceCalibration(errorMessage=''){
  dlyDistanceOffsetMs=null;
  dlyDistanceCalError=errorMessage;
  updateDlyUnitUi();
}
document.querySelectorAll('#dlyUnitSeg button').forEach(b=>b.addEventListener('click',function(){
  dlyDisplayUnit=this.dataset.unit==='m'?'m':'ms';updateDlyUnitUi();
  const st=document.getElementById('dlyStatus');
  if(st&&st.dataset.delayResult==='path'&&dlyLastPathResult)renderDelayPathResult(dlyLastPathResult);
  else if(st&&st.dataset.delayResult==='speaker'&&dlyLastSpeakerResult)renderSpeakerMeasurementStatus(dlyLastSpeakerResult.index,dlyLastSpeakerResult.result);
  else if(st&&dlyDisplayUnit==='m'&&!Number.isFinite(dlyDistanceOffsetMs))st.textContent="To measure distance: place the microphone at a known distance and click \"calibrate distance\".";
}));

function fft(re,im,inv){
  const n=re.length;
  for(let i=1,j=0;i<n;i++){ let bit=n>>1; for(;j&bit;bit>>=1) j^=bit; j^=bit;
    if(i<j){ const tr=re[i];re[i]=re[j];re[j]=tr; const ti=im[i];im[i]=im[j];im[j]=ti; } }
  for(let len=2;len<=n;len<<=1){
    const ang=(inv?2:-2)*Math.PI/len, wr=Math.cos(ang), wi=Math.sin(ang);
    for(let i=0;i<n;i+=len){ let cwr=1,cwi=0;
      for(let k=0;k<len/2;k++){
        const a=i+k, b=i+k+len/2;
        const vr=re[b]*cwr-im[b]*cwi, vi=re[b]*cwi+im[b]*cwr;
        re[b]=re[a]-vr; im[b]=im[a]-vi; re[a]+=vr; im[a]+=vi;
        const t=cwr*wr-cwi*wi; cwi=cwr*wi+cwi*wr; cwr=t;
      }
    }
  }
  if(inv){ for(let i=0;i<n;i++){ re[i]/=n; im[i]/=n; } }
}

let dlyState='idle', timeDataRef=null;
document.querySelectorAll('#meterModeSeg button').forEach(b=>b.addEventListener('click',function(){
  document.querySelectorAll('#meterModeSeg button').forEach(x=>x.classList.remove('on'));
  this.classList.add('on'); meterMode=this.dataset.m;
}));
function levelDb(buf,n){
  const len=buf.length; n=n||len; const start=Math.max(0,len-n);
  if(meterMode==='peak'){ let m=0; for(let i=start;i<len;i++){ const a=Math.abs(buf[i]); if(a>m)m=a; } return 20*Math.log10(m+1e-9); }
  let s=0; for(let i=start;i<len;i++){ const v=buf[i]; s+=v*v; } return 20*Math.log10(Math.sqrt(s/(len-start))+1e-9);
}
function gainClass(db){
  if(db>=-1) return ['clip',"Clipping!"];
  if(db>=-8) return ['hi',"Strong ("+db.toFixed(0)+')'];
  if(db>=-40) return ['ok',"Good ("+db.toFixed(0)+')'];
  return ['lo',"Weak ("+db.toFixed(0)+')'];
}
function setGainEl(fill,lbl,db){
  let s=db;
  if(fill){
    s=fill._sdb; if(s==null||!isFinite(s)) s=db;
    s += (db>s ? 0.55 : 0.035) * (db - s);
    fill._sdb=s;
    fill.style.width=Math.max(2,Math.min(100,(s+60)/60*100))+'%';
  }
  const [cls,txt]=gainClass(s);
  if(fill) fill.className='fill '+cls;
  if(lbl){ lbl.className='gainLbl '+cls; lbl.textContent=txt; }
}
function setGain(id, db){ setGainEl(document.getElementById(id+'Fill'), document.getElementById(id+'Gain'), db); }

function delayChecksHtml(res){
  const checks=res&&Array.isArray(res.checks)?res.checks:[];
  let html="<span class=\"delayChecks\" title=\"Three stability tests\">";
  for(let i=0;i<3;i++)html+='<i class="'+(checks[i]&&checks[i].reliable?'ok':'bad')+'"></i>';
  return html+'</span>';
}
function delayFailureText(res,silent){
  if(res?.reason)return res.reason;
  if(silent==='mic')return "The microphone did not pick up a signal — check gain and connection.";
  if(silent==='ref')return "Input 2 (Reference) is quiet — check the routing from the mixer.";
  const bw=res&&Number.isFinite(res.bandwidthHz)?res.bandwidthHz:0;
  const checks=res&&Number.isFinite(res.validChecks)?res.validChecks:0;
  const conf=res&&Number.isFinite(res.confidence)?Math.round(res.confidence*100):0;
  if(res&&res.method==='noise'&&bw>0&&bw<900){
    return "Pink Noise measurement unreliable — the usable bandwidth is too narrow ("+Math.round(bw)+" Hz). Try Sweep, level up or get a little closer to the PA.";
  }
  if(res?.method==='sweep'&&bw>0&&bw<120)return "Sub bandwidth / arrival is unclear ("+Math.round(bw)+" Hz). Choose Sub sweep (25–160 Hz), check REF and move away from reflections. Filter delay is included.";
  if(res&&checks)return "UNSTABLE — only "+checks+" of 3 checks matched · confidence "+conf+"%. Try a sweep, increase the level or reduce nearby reflections.";
  return "No clear arrival time found - make sure both channels are receiving the same broadband signal. If you're working remotely from the PA, try Sweep.";
}
function dlyPathResultHtml(ms){
  const displayed=delayDisplayValue(ms,dlyDisplayUnit,dlyDistanceOffsetMs);
  if(dlyDisplayUnit==='m'&&displayed){
    return "Approximate acoustic distance:<b>"+displayed.value.toFixed(2)+" meter</b><br><span style=\"font-size:11px;color:var(--dim)\">after subtracting the calibrated system offset</span>";
  }
  if(dlyDisplayUnit==='m'){
    return "<span style=\"color:var(--warn)\">Unable to display distance before calibration against known distance</span>";
  }
  return "Total path time: <b>"+ms.toFixed(2)+' ms</b>';
}
function renderDelayPathResult(res){
  const st=document.getElementById('dlyStatus');
  const ms=res.ms;
  const spread=dlyDisplayUnit==='m'
    ? (Number.isFinite(dlyDistanceOffsetMs)?delayMsToMeters(res.spreadMs).toFixed(2)+'m':'—')
    : res.spreadMs.toFixed(2)+'ms';
  const confidencePct=Math.round(res.confidence*100);
  const stableLabel=res.reliable?'STABLE ✓':'UNSTABLE';
  const bw=Number.isFinite(res.bandwidthHz)&&res.bandwidthHz>0?Math.round(res.bandwidthHz):null;
  const method=res.subSweep?'SUB SWEEP':res.method==='sweep'?'SWEEP':(res.method==='noise'?'PINK / NOISE':'AUTO');
  const quality=stableLabel+' · '+res.validChecks+'/3 · Confidence '+confidencePct+"% · Dispersion "+spread;
  const acousticDistance=(ms>0?delayMsToMeters(ms):null);
  const diagnostic='<br><span style="font-size:11px;color:var(--dim)">'+method+(bw?' · Usable bandwidth ≈ '+bw+' Hz':'')+(res.subSweep?' · Estimated precision ≈ '+res.uncertaintyMs.toFixed(1)+' ms · Includes crossover / filter delay':'')+(acousticDistance!=null?" · Equivalent transit time ≈ "+acousticDistance.toFixed(1)+'m':'')+'</span>';
  const alternativeValues=res.alternatives&&res.alternatives.length
    ? res.alternatives.map(v=>{
        const displayed=delayDisplayValue(v,dlyDisplayUnit,dlyDistanceOffsetMs);
        return displayed?(displayed.unit==='m'?'≈'+displayed.value.toFixed(2)+'m':(v>=0?'+':'')+displayed.value.toFixed(1)+'ms'):null;
      }).filter(Boolean).join(', ')
    : '';
  const alternatives=alternativeValues?"<br>alternate peaks: "+alternativeValues:'';
  st.innerHTML=dlyPathResultHtml(ms)+' '+delayChecksHtml(res)+'<br><span style="font-size:11px;color:var(--dim)">'+quality+(dlyDisplayUnit==='ms'?" · Do not convert this number to distance":'')+alternatives+'</span>'+diagnostic;
  st.dataset.delayResult='path';
}
function measureDelay(sourceKind){ runDelayCapture(document.getElementById('dlyMeasBtn'), (res, silent)=>{
  const st=document.getElementById('dlyStatus');
  dlyLastSpeakerResult=null;
  if(!res||!res.reliable){ dlyLastPathResult=null;delete st.dataset.delayResult;st.textContent=delayFailureText(res,silent); return; }
  dlyLastPathResult=res;
  renderDelayPathResult(res);
},{maxDelayMs:delaySearchMs,mode:'arrival',signalType:sourceKind}); }
function delayChunkSize(sr,maxDelayMs){
  const required=Math.ceil(sr*Math.max(2,Math.min(100,Number(maxDelayMs)||50))/1000);
  let n=8192; while(n/2-2<required&&n<65536)n*=2; return n;
}
// Align PCM before windowing: phase rotation alone cannot align a chirp's
// changing instantaneous frequency. Both sources use the same locked delay.
function computeAlignedPhaseSnapshot(ref,mic,sr,options){
  const n=Math.max(8192,Math.min(32768,Number(options.fftN)||16384)),half=n/2;
  const delay=Number(options.delaySamples)||0,refOffset=Math.max(0,-delay),micOffset=Math.max(0,delay);
  const length=Math.min(ref.length-refOffset,mic.length-micOffset)-1;
  const pxx=new Float64Array(half),pyy=new Float64Array(half),re=new Float64Array(half),im=new Float64Array(half);
  const sample=(a,index)=>{const i=Math.floor(index),t=index-i;return a[i]*(1-t)+a[i+1]*t;};
  let frames=0;
  for(let start=0;start+n<=length;start+=n/2){
    const xr=new Float64Array(n),xi=new Float64Array(n),yr=new Float64Array(n),yi=new Float64Array(n);
    for(let i=0;i<n;i++){const w=.5*(1-Math.cos(2*Math.PI*i/(n-1)));xr[i]=sample(ref,start+i+refOffset)*w;yr[i]=sample(mic,start+i+micOffset)*w;}
    fft(xr,xi,false);fft(yr,yi,false);frames++;
    for(let k=0;k<half;k++){pxx[k]+=xr[k]*xr[k]+xi[k]*xi[k];pyy[k]+=yr[k]*yr[k]+yi[k]*yi[k];re[k]+=yr[k]*xr[k]+yi[k]*xi[k];im[k]+=yi[k]*xr[k]-yr[k]*xi[k];}
  }
  const ph=new Float32Array(half),mag=new Float32Array(half),coh=new Float32Array(half);
  for(let k=0;k<half;k++){ph[k]=Math.atan2(im[k],re[k]);mag[k]=20*Math.log10(Math.hypot(re[k],im[k])/(pxx[k]+1e-12)+1e-12);coh[k]=Math.max(0,Math.min(1,(re[k]*re[k]+im[k]*im[k])/(pxx[k]*pyy[k]+1e-12)));}
  return {ph,mag,coh,refPower:pxx,micPower:pyy,sr,fftN:n,frames,delaySamples:delay};
}
let delayEstimatorUrl=null;
function createDelayEstimator(){
  if(!delayEstimatorUrl){
    // Use the same numerical implementation in the worker and accuracy tests.
    const code=[fft,delayChunkSize,computeDelay,computeSweepDelay,computeStableDelay,computeAlignedPhaseSnapshot].map(fn=>fn.toString()).join('\n');
    delayEstimatorUrl=URL.createObjectURL(new Blob([code,'\nonmessage=e=>{try{postMessage({result:(e.data.options.phaseSnapshot?computeAlignedPhaseSnapshot:computeStableDelay)(e.data.ref,e.data.mic,e.data.sampleRate,e.data.options)});}catch(error){postMessage({error:error.message});}};'],{type:'text/javascript'}));
  }
  return new Worker(delayEstimatorUrl);
}
function runDelayCapture(btn, cb, options){
  options=options||{};
  if(!running||!analyserRef||!source||refChannel<0||refChannel===measChannel){ v3Toast("Assign separate MIC and REF inputs in I/O before measuring."); if(options.phaseSnapshot)cb({reason:'Assign separate MIC and REF inputs and start audio.'});return; }
  if(measureBusy()&&!(options.phaseSnapshot&&phMeasuring&&dlyState==='idle')){ alert("Another measurement is active - wait for it to end."); return; }
  unfreezeForMeasure();
  dlyState='measuring';
  const prevTxt=btn?btn.textContent:''; if(btn){btn.textContent="Check 1 · 2 · 3…";btn.style.opacity=.5;btn.disabled=true;}
  const sr=audioCtx.sampleRate;
  const maxDelayMs=Math.max(20,Math.min(100,Number(options.maxDelayMs)||delaySearchMs));
  const minCapture=delayChunkSize(sr,maxDelayMs)*3/sr+.35;
  const requestedSignal=options.signalType;
  const signalType=isSweepSource(requestedSignal)?'sweep'
    :(requestedSignal==='pink'||requestedSignal==='noise')?'noise'
    :(genOn&&genType==='sweep')?'sweep'
    :(genOn&&(genType==='pink'||genType==='white'))?'noise':'auto';
  const captureSec = options.phaseSnapshot ? (isSweepSource(requestedSignal)?Math.max(5,genSweepDur+.8):3.2) : signalType==='sweep' ? Math.max(3.2,minCapture,genSweepDur+0.8) : Math.max(3.2,minCapture);
  const want=Math.floor(sr*captureSec);
  const mic=new Float32Array(want), ref=new Float32Array(want); let pos=0;
  let workletNode;
  try {
    workletNode = new AudioWorkletNode(audioCtx, 'recorder-worklet',{channelCount:chReceived,channelCountMode:'explicit',channelInterpretation:'discrete'});
  } catch(e) {
    alert("AudioWorklet not loaded. Open the site through a server (eg Live Server in VSCode) and not as a file from a folder.");
    dlyState='idle'; if(btn){btn.textContent=prevTxt;btn.style.opacity=1;btn.disabled=false;}
    if(options.phaseSnapshot)cb({reason:'Audio recorder could not start. Retry the measurement.'});return;
  }

  const captureSource=source,captureContext=audioCtx;
  const mute=captureContext.createGain();mute.gain.value=0;
  captureSource.connect(workletNode);workletNode.connect(mute);mute.connect(captureContext.destination);
  let finished=false,detached=false,timeout=null,estimator=null;
  const detachRecorder=()=>{
    if(detached)return;detached=true;
    workletNode.port.postMessage({cmd:'stop'});workletNode.port.onmessage=null;
    try{captureSource.disconnect(workletNode);}catch(_){}workletNode.disconnect();mute.disconnect();
  };
  const cleanup=()=>{
    if(finished)return;finished=true;clearTimeout(timeout);
    detachRecorder();estimator?.terminate();estimator=null;
    if(delayCaptureCleanup===cancel)delayCaptureCleanup=null;
    dlyState='idle';if(btn){btn.textContent=prevTxt;btn.style.opacity=1;btn.disabled=false;}
  };
  const fail=reason=>{if(finished)return;cleanup();cb({reliable:false,reason});};
  const complete=error=>{
    if(finished||detached)return;
    if(error||pos!==want){fail(error||'Incomplete audio capture. Retry the measurement.');return;}
    detachRecorder();clearTimeout(timeout);
    const m=tfSwap?ref:mic,r=tfSwap?mic:ref;
    const rmsOf=a=>{let sum=0;for(const value of a)sum+=value*value;return Math.sqrt(sum/a.length);};
    const micRms=rmsOf(m),refRms=rmsOf(r);
    if(micRms<1e-4||refRms<1e-4){cleanup();cb(null,micRms<1e-4?'mic':'ref');return;}
    try{
      estimator=createDelayEstimator();
      estimator.onmessage=e=>{
        if(finished)return;
        if(e.data.error){fail('Delay analysis failed. Retry the measurement.');return;}
        const delayResult=e.data.result;cleanup();
        if(delayResult?.reliable&&Number.isFinite(delayResult.ms)&&typeof window.recordDelayReliability==='function'){
          delayResult.repeatability=window.recordDelayReliability(delayResult.ms,delayResult.confidence||1);window.lastDelayRepeatability=delayResult.repeatability;
        }
        cb(delayResult);
      };
      estimator.onerror=()=>fail('Delay analysis failed. Retry the measurement.');
      timeout=setTimeout(()=>fail('Delay analysis timed out. Retry the measurement.'),30000);
      estimator.postMessage({ref:r,mic:m,sampleRate:sr,options:{maxDelayMs,signalType,subSweep:requestedSignal==='sub-sweep'||!!options.subSweep,phaseSnapshot:!!options.phaseSnapshot,delaySamples:options.delaySamples,fftN:options.fftN}},[r.buffer,m.buffer]);
    }catch(_){
      fail('Delay analysis could not start. Retry the measurement.');
    }
  };
  const cancel=()=>fail("Audio capture was interrupted. Input is recovering; repeat the measurement.");
  delayCaptureCleanup=cancel;
  workletNode.port.onmessage=e=>{
    if(finished)return;
    if(e.data.error){complete(e.data.error);return;}
    if(e.data.done){complete();return;}
    const c0=e.data.mic,c1=e.data.ref;
    if(!c0||!c1||c0.length!==c1.length){complete('Invalid audio capture packet.');return;}
    const len=Math.min(c0.length,want-pos);mic.set(c0.subarray(0,len),pos);ref.set(c1.subarray(0,len),pos);pos+=len;
  };
  workletNode.port.postMessage({cmd:'start',micChannel:measChannel,refChannel:refChannel,frames:want});
  timeout=setTimeout(()=>complete('Audio capture timed out. Check input routing and retry.'),captureSec*1000+5000);

}

safeOn('dlyLoopbackBtn','click',function(){
  if(!confirm("A connection test requires that the exact same signal arrives at both inputs.\nConnect/route the same Reference to MIC 1 and REF 2, then continue."))return;
  const btn=this,st=document.getElementById('dlyStatus');
  dlyLastPathResult=null;dlyLastSpeakerResult=null;delete st.dataset.delayResult;
  pickSource(sourceKind=>runDelayCapture(btn,(res,silent)=>{
    if(!res||!res.reliable){st.textContent=delayFailureText(res,silent);return;}
    const ok=Math.abs(res.ms)<=.30;
    st.innerHTML=(ok?"✓ The connection is synchronized":"⚠ Input timing difference detected")+': <b>'+res.ms.toFixed(2)+' ms</b> '+delayChecksHtml(res)+'<br><span style="font-size:11px;color:'+(ok?'var(--dim)':'var(--warn)')+'">'+(ok?"You can continue measuring speakers.":"Check processing, routing or plugins on either channel before taking field measurements.")+'</span>';
  },{maxDelayMs:20,mode:'loopback',signalType:sourceKind}),3800);
});

safeOn('dlyDistanceCalBtn','click',function(){
  const input=document.getElementById('dlyKnownDistance');
  const known=Number(input&&input.value);
  const btn=this,st=document.getElementById('dlyStatus');
  dlyLastPathResult=null;dlyLastSpeakerResult=null;delete st.dataset.delayResult;
  if(!Number.isFinite(known)||known<.2||known>20){
    resetDistanceCalibration("Enter a known distance between 0.2 and 20 meters");
    st.innerHTML="<span style=\"color:var(--hot)\">✕ Calibration did not start:</span>Enter a valid known distance between 0.2 and 20 meters.";
    return;
  }
  if(input)input.value=known.toFixed(1);
  resetDistanceCalibration();
  st.textContent="Place the microphone exactly "+known.toFixed(1)+" meters from the speaker and keep the same routing.";
  pickSource(()=>runDelayCapture(btn,(res,silent)=>{
    if(!res||!res.reliable){st.textContent=delayFailureText(res,silent);return;}
    const check=validateDistanceCalibration(res.ms,known);
    if(!check.ok){
      const measured=Number.isFinite(check.measuredMaxM)?check.measuredMaxM.toFixed(2):'—';
      const reason="Entered "+known.toFixed(1)+"m, but the arrival time "+res.ms.toFixed(2)+"ms fits at most approx."+measured+'m';
      resetDistanceCalibration(reason);
      dlyDisplayUnit='m';updateDlyUnitUi();
      st.innerHTML="<span style=\"color:var(--hot)\">✕ The calibration was rejected and not saved.</span> "+reason+".<br><span style=\"font-size:11px;color:var(--dim)\">Check the distance from the acoustic center of the speaker and run calibration again.</span>";
      return;
    }
    dlyDistanceKnownM=known;
    dlyDistanceOffsetMs=check.offsetMs;
    dlyDistanceCalError='';
    dlyDisplayUnit='m';
    updateDlyUnitUi();
    const clampNote=check.clamped?" · Deviation of "+Math.abs(check.rawOffsetMs).toFixed(2)+"ms offset removed within tolerance":'';
    st.innerHTML="✓ Distance calibration is saved for the session:<b>"+known.toFixed(1)+'m</b> '+delayChecksHtml(res)+"<br><span style=\"font-size:11px;color:var(--dim)\">Measured "+res.ms.toFixed(2)+"ms · expected acoustic time "+check.acousticMs.toFixed(2)+"ms · System offset "+dlyDistanceOffsetMs.toFixed(2)+'ms'+clampNote+'.</span>';
  },{maxDelayMs:delaySearchMs,mode:'distance-calibration'}),3800);
});

const DLY_NAMES=['Top','Sub','FF'];
function dlyName(i){ return DLY_NAMES[i] || ("Speaker "+(i+1)); }
let dlySpeakers=[{name:dlyName(0),ms:null,confidence:0,spreadMs:null},{name:dlyName(1),ms:null,confidence:0,spreadMs:null}];
let dlyAnchor=0;
function setDlyCount(n){
  const cur=dlySpeakers.length;
  if(n>cur){ for(let i=cur;i<n;i++) dlySpeakers.push({name:dlyName(i),ms:null,confidence:0,spreadMs:null}); }
  else if(n<cur){ dlySpeakers=dlySpeakers.slice(0,n); if(dlyAnchor>=n) dlyAnchor=0; }
  renderDlySpk();
}
function renderDlySpk(){
  const box=document.getElementById('dlySpk'); if(!box) return;
  box.innerHTML=dlySpeakers.map((s,i)=>{
    let add='—';
    if(s.ms!=null && dlySpeakers[dlyAnchor] && dlySpeakers[dlyAnchor].ms!=null){
      if(i===dlyAnchor) add="<span style=\"color:var(--accent)\">Anchor · Target</span>";
      else{ const d=dlySpeakers[dlyAnchor].ms - s.ms;
        const equivalentM=delayMsToMeters(Math.abs(d));
        if(Math.abs(d)<=.05)add="<b style=\"color:var(--accent)\">✓ Aligned to anchor</b>";
        else if(d>0)add=dlyDisplayUnit==='m'
          ? "<b style=\"color:var(--accent)\">Equivalent delay +"+equivalentM.toFixed(2)+'m</b>'
          : "<b style=\"color:var(--accent)\">Add "+d.toFixed(2)+' ms</b>';
        else add=dlyDisplayUnit==='m'
          ? "<span style=\"color:var(--warn)\">Later by"+equivalentM.toFixed(2)+"m<br>Select it as anchor</span>"
          : "<span style=\"color:var(--warn)\">Later by"+Math.abs(d).toFixed(2)+"ms<br>select it as anchor</span>"; }
    }
    const distance=s.ms==null?null:calibratedDistanceMeters(s.ms,dlyDistanceOffsetMs);
    const time=s.ms==null?"Not yet measured"
      :dlyDisplayUnit==='m'
        ?(distance==null?"Distance calibration required":'≈ '+distance.toFixed(2)+' m')
        :"path "+s.ms.toFixed(2)+' ms'+(s.spreadMs!=null?' · ±'+(s.spreadMs/2).toFixed(2):'');
    return '<div class="dlySpeakerRow '+(i===dlyAnchor?'anchor':'')+'">'+
      '<span class="dlyAnchor" data-a="'+i+"\" title=\"Select as anchor\">"+(i===dlyAnchor?'●':'○')+'</span>'+
      '<input class="posName" data-i="'+i+'" value="'+escapeHtml(s.name||dlyName(i))+'">'+
      '<span class="dlyTime">'+time+'</span>'+
      '<button class="toggle dlyMeasOne" data-i="'+i+"\">Measure</button>"+
      '<span class="dlyDelta">'+add+'</span>'+
      '</div>';
  }).join('');
  box.querySelectorAll('.dlyAnchor').forEach(a=>a.addEventListener('click',function(){ dlyAnchor=+this.dataset.a; renderDlySpk(); }));
  box.querySelectorAll('.posName').forEach(inp=>inp.addEventListener('change',function(){ const i=+this.dataset.i; if(dlySpeakers[i]) dlySpeakers[i].name=this.value; }));
  box.querySelectorAll('.dlyMeasOne').forEach(b=>b.addEventListener('click',function(){
    const i=+this.dataset.i, btn=this;
    const status=document.getElementById('dlyStatus');dlyLastPathResult=null;dlyLastSpeakerResult=null;if(status)delete status.dataset.delayResult;
    pickSource(sourceKind=>runDelayCapture(btn,(res,silent)=>{
      if(res==null){ btn.textContent="Failed"; setTimeout(()=>btn.textContent="Measure",1500); return; }
      if(!res.reliable){ btn.textContent="Unstable"; const st=document.getElementById('dlyStatus');if(st)st.textContent=delayFailureText(res,silent);setTimeout(()=>btn.textContent="Measure",1800); return; }
      dlySpeakers[i].ms=res.ms;dlySpeakers[i].confidence=res.confidence;dlySpeakers[i].spreadMs=res.spreadMs;
      dlyLastSpeakerResult={index:i,result:res};renderSpeakerMeasurementStatus(i,res);
      renderDlySpk();
    },{maxDelayMs:delaySearchMs,mode:'speaker',signalType:sourceKind}),3800,DELAY_SOURCE_OPTIONS);
  }));
}
function renderSpeakerMeasurementStatus(i,res){
  const st=document.getElementById('dlyStatus');if(!st||!res)return;
  const displayed=delayDisplayValue(res.ms,dlyDisplayUnit,dlyDistanceOffsetMs);
  const value=displayed?(displayed.unit==='m'?displayed.value.toFixed(2)+'m':displayed.value.toFixed(2)+'ms'):"Saved · Calibration required to display meters";
  st.innerHTML='✓ '+escapeHtml((dlySpeakers[i]&&dlySpeakers[i].name)||dlyName(i))+" Saved:<b>"+value+'</b> '+delayChecksHtml(res)+(res.subSweep?' · Sub sweep · Estimated precision ≈ '+res.uncertaintyMs.toFixed(1)+'ms · Includes crossover / filter delay':'')+" · Now measure the next speaker without moving the microphone.";
  st.dataset.delayResult='speaker';
}
document.querySelectorAll('#dlyCountSeg button').forEach(b=>b.addEventListener('click',function(){
  document.querySelectorAll('#dlyCountSeg button').forEach(x=>x.classList.remove('on'));
  this.classList.add('on'); setDlyCount(+this.dataset.n);
}));
renderDlySpk();
updateDlyUnitUi();

function computeDelay(ref, mic, sr, options){
  options=options||{};
  const L = Math.min(ref.length, mic.length);
  const maxDelayMs=Math.max(2,Math.min(100,Number(options.maxDelayMs)||50));
  const chunkSize=delayChunkSize(sr,maxDelayMs);
  const hopSize=chunkSize/2;
  const maxLag=Math.min(Math.floor(sr*maxDelayMs/1000),chunkSize/2-2);
  if(L < chunkSize) return null;

  const numChunks = Math.floor((L - chunkSize) / hopSize) + 1;
  if(numChunks < 1) return null;

  const avgCorr = new Float64Array(chunkSize);
  const xr = new Float64Array(chunkSize);
  const xi = new Float64Array(chunkSize);
  const yr = new Float64Array(chunkSize);
  const yi = new Float64Array(chunkSize);

  const win = new Float32Array(chunkSize);
  for(let i = 0; i < chunkSize; i++){
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (chunkSize - 1)));
  }

  const chunkLags=[];
  let activeBinSum=0;
  let validChunks = 0;
  for(let c = 0; c < numChunks; c++){
    const offset = c * hopSize;
    let eRef = 0, eMic = 0;

    for(let i = 0; i < chunkSize; i++){
      const rVal = ref[offset + i] * win[i];
      const mVal = mic[offset + i] * win[i];
      xr[i] = rVal; xi[i] = 0;
      yr[i] = mVal; yi[i] = 0;
      eRef += rVal * rVal;
      eMic += mVal * mVal;
    }

    if(eRef < 1e-7 || eMic < 1e-7) continue;

    fft(xr, xi, false);
    fft(yr, yi, false);

    let crossMax=0;
    for(let k=1;k<chunkSize/2;k++){
      const f=k*sr/chunkSize;if(f<25||f>8000)continue;
      const cr=yr[k]*xr[k]+yi[k]*xi[k],ci=yi[k]*xr[k]-yr[k]*xi[k];
      crossMax=Math.max(crossMax,Math.hypot(cr,ci));
    }
    let activeBins=0;
    // GCC-PHAT with a useful acoustic band. Reject DC/subsonic content and
    // down-weight the noisy top octave; both otherwise create false cycle locks.
    for(let k = 0; k < chunkSize; k++){
      const signedK=k<=chunkSize/2?k:k-chunkSize;
      const f=Math.abs(signedK)*sr/chunkSize;
      const cr = yr[k] * xr[k] + yi[k] * xi[k];
      const ci = yi[k] * xr[k] - yr[k] * xi[k];
      const mag = Math.hypot(cr, ci) + 1e-9;
      if(k>0&&k<chunkSize/2&&f>=25&&f<=8000&&mag>=crossMax*.08)activeBins++;
      let w=0;
      if(f>=25&&f<=8000){
        const low=Math.min(1,(f-25)/35);
        const high=Math.min(1,(8000-f)/2000);
        w=Math.max(0,Math.min(low,high));
      }
      xr[k]=w*cr/mag;
      xi[k]=w*ci/mag;
    }
    fft(xr,xi,true);
    let localBest=-Infinity,localLag=0;
    for(let lag=-maxLag;lag<=maxLag;lag++){
      const idx=lag<0?chunkSize+lag:lag;
      const v=xr[idx];
      avgCorr[idx]+=v;
      if(v>localBest){localBest=v;localLag=lag;}
    }
    chunkLags.push(localLag);
    activeBinSum+=activeBins;
    validChunks++;
  }

  if(validChunks === 0) return null;

  for(let lag=-maxLag;lag<=maxLag;lag++){
    const idx=lag<0?chunkSize+lag:lag;
    avgCorr[idx]/=validChunks;
  }
  const peaks=[];
  for(let lag=-maxLag+1;lag<maxLag;lag++){
    const idx=lag<0?chunkSize+lag:lag;
    const prev=(lag-1)<0?chunkSize+lag-1:lag-1;
    const next=(lag+1)<0?chunkSize+lag+1:lag+1;
    const v=avgCorr[idx];
    if(v>=avgCorr[prev]&&v>avgCorr[next]) peaks.push({lag,v});
  }
  if(!peaks.length)return null;
  peaks.sort((a,b)=>b.v-a.v);
  const strongest=peaks[0];
  // Prefer the earliest plausible arrival among near-equal correlation peaks.
  // A late room reflection or one extra bass cycle must not beat the direct sound.
  const near=peaks.filter(p=>p.v>=strongest.v*.82).sort((a,b)=>Math.abs(a.lag)-Math.abs(b.lag));
  const chosen=near[0]||strongest;
  const idx=chosen.lag<0?chunkSize+chosen.lag:chosen.lag;
  const left=(chosen.lag-1)<0?chunkSize+chosen.lag-1:chosen.lag-1;
  const right=(chosen.lag+1)<0?chunkSize+chosen.lag+1:chosen.lag+1;
  const denom=avgCorr[left]-2*avgCorr[idx]+avgCorr[right];
  const frac=Math.abs(denom)>1e-12?.5*(avgCorr[left]-avgCorr[right])/denom:0;
  const lag=chosen.lag+Math.max(-.5,Math.min(.5,frac));
  const sorted=chunkLags.slice().sort((a,b)=>a-b);
  const median=sorted[Math.floor(sorted.length/2)];
  const consistent=chunkLags.filter(v=>Math.abs(v-median)<=Math.max(3,sr*.0005)).length/validChunks;
  const deviations=chunkLags.map(v=>Math.abs(v-median)/sr*1000).sort((a,b)=>a-b);
  const chunkSpreadMs=deviations[Math.min(deviations.length-1,Math.floor(deviations.length*.9))]||0;
  const rival=peaks.find(p=>Math.abs(p.lag-chosen.lag)>Math.max(4,sr*.001));
  const separation=rival?Math.max(0,Math.min(1,(chosen.v-rival.v)/(Math.abs(chosen.v)+1e-12))):1;
  const confidence=Math.max(0,Math.min(1,.65*consistent+.35*separation));
  const activeBins=activeBinSum/validChunks;
  const broadbandScore=Math.max(0,Math.min(1,(activeBins-6)/30));
  const finalConfidence=confidence*broadbandScore;
  const alternatives=peaks.filter(p=>p!==chosen&&p.v>=strongest.v*.65).slice(0,3).map(p=>p.lag/sr*1000);
  const bandwidthHz=activeBins*sr/chunkSize;
  return {ms:lag/sr*1000,samples:lag,confidence:finalConfidence,reliable:finalConfidence>=.58&&consistent>=.55&&activeBins>=18,alternatives,maxDelayMs,activeBins,bandwidthHz,consistent,validChunks,chunkSpreadMs,method:'noise'};
}

// Full-capture GCC-PHAT for non-stationary excitation (swept sine). A sweep is
// only a single tone inside any short window, so the per-chunk estimator above
// starves for broadband content and rejects it. Correlated across the entire
// capture, however, the sweep sweeps through the whole band and produces one of
// the sharpest cross-correlation peaks there is. We still run three overlapping
// wide windows for a real stability check that stays broadband on a sweep.
function computeSweepDelay(ref,mic,sr,options){
  options=options||{};
  const L=Math.min(ref.length,mic.length);
  const maxDelayMs=Math.max(2,Math.min(100,Number(options.maxDelayMs)||50));
  if(L<8192)return null;
  const subSweep=!!options.subSweep;
  const lowHz=25,highHz=subSweep?160:16000;
  const maxFft=1<<19;
  const maxLag=Math.min(Math.floor(sr*maxDelayMs/1000),maxFft/2-2);
  if(maxLag<2)return null;
  // Keep enough zero padding for a linear (not circular) correlation at every
  // supported search range. Long 96 kHz captures are analysed as three wide
  // representative windows instead of silently overflowing the FFT buffers.
  const pad=Math.max(64,maxLag*2+2);
  const maxSeg=Math.max(8192,maxFft-pad);
  const mainSeg=Math.min(L,maxSeg);
  // Broad-band sweeps remain broadband in shorter windows, but a sub-only
  // sweep needs most of its duration to retain enough occupied bandwidth.
  const sideSeg=Math.min(mainSeg,Math.max(8192,Math.floor(L*.82)));
  const centerStart=Math.max(0,Math.floor((L-mainSeg)/2));
  const windows=L>maxSeg
    ? [[centerStart,centerStart+mainSeg],[0,mainSeg],[L-mainSeg,L]]
    : [[0,L],[0,sideSeg],[L-sideSeg,L]];
  const results=[];

  for(let wi=0;wi<windows.length;wi++){
    const ws=windows[wi][0],we=windows[wi][1],seg=we-ws;
    if(seg<4096){results.push(null);continue;}
    let N=1;while(N<seg+pad)N<<=1;
    if(N>maxFft){results.push(null);continue;}
    const xr=new Float64Array(N),xi=new Float64Array(N),yr=new Float64Array(N),yi=new Float64Array(N);
    // Light Tukey taper (10% each edge) so a sweep that does not start/stop
    // exactly at the capture boundary does not smear the spectrum.
    const taper=Math.max(1,Math.floor(seg*0.1));
    let eRef=0,eMic=0;
    for(let i=0;i<seg;i++){
      let w=1;
      if(i<taper)w=0.5*(1-Math.cos(Math.PI*i/taper));
      else if(i>=seg-taper)w=0.5*(1-Math.cos(Math.PI*(seg-1-i)/taper));
      const rv=ref[ws+i]*w,mv=mic[ws+i]*w;
      xr[i]=rv;yr[i]=mv;eRef+=rv*rv;eMic+=mv*mv;
    }
    if(eRef<1e-7||eMic<1e-7){results.push(null);continue;}
    fft(xr,xi,false);fft(yr,yi,false);
    let crossMax=0;
    for(let k=1;k<N/2;k++){
      const f=k*sr/N;if(f<lowHz||f>highHz)continue;
      const cr=yr[k]*xr[k]+yi[k]*xi[k],ci=yi[k]*xr[k]-yr[k]*xi[k];
      const m=Math.hypot(cr,ci);if(m>crossMax)crossMax=m;
    }
    let activeBins=0,activeLo=Infinity,activeHi=0;
    for(let k=0;k<N;k++){
      const signedK=k<=N/2?k:k-N,f=Math.abs(signedK)*sr/N;
      const cr=yr[k]*xr[k]+yi[k]*xi[k],ci=yi[k]*xr[k]-yr[k]*xi[k];
      const mag=Math.hypot(cr,ci)+1e-12;
      if(k>0&&k<N/2&&f>=lowHz&&f<=highHz&&mag>=crossMax*.05){activeBins++;activeLo=Math.min(activeLo,f);activeHi=Math.max(activeHi,f);}
      let w=0;
      if(f>=20&&f<=18000){
        const lo=Math.min(1,(f-20)/40),hi=Math.min(1,(18000-f)/3000);
        w=Math.max(0,Math.min(lo,hi));
      }
      // PHAT must not amplify silent / stop-band bins into equal-weight noise.
      if(f<lowHz||f>highHz)w=0;
      else w*=Math.min(1,Math.pow(mag/(crossMax*.05+1e-12),2));
      xr[k]=w*cr/mag;xi[k]=w*ci/mag;
    }
    fft(xr,xi,true);
    let best=-Infinity,bestLag=0;
    for(let lag=-maxLag;lag<=maxLag;lag++){
      const idx=lag<0?N+lag:lag,v=xr[idx];
      if(v>best){best=v;bestLag=lag;}
    }
    const bandwidthHz=activeBins?Math.max(0,activeHi-activeLo):0;
    // A narrow-band sub sweep has a naturally wide correlation lobe. Do not
    // count the shoulders of that same lobe as rival arrivals.
    const resolutionMs=bandwidthHz>0?1000/bandwidthHz:Infinity;
    const guardMs=Math.min(12,Math.max(.6,resolutionMs*1.5));
    const guard=Math.max(4,Math.round(sr*guardMs/1000));
    let second=-Infinity;
    for(let lag=-maxLag;lag<=maxLag;lag++){
      if(Math.abs(lag-bestLag)<=guard)continue;
      const idx=lag<0?N+lag:lag;if(xr[idx]>second)second=xr[idx];
    }
    const li=(bestLag-1)<0?N+bestLag-1:bestLag-1;
    const cidx=bestLag<0?N+bestLag:bestLag;
    const ri=(bestLag+1)<0?N+bestLag+1:bestLag+1;
    const denom=xr[li]-2*xr[cidx]+xr[ri];
    const frac=Math.abs(denom)>1e-12?.5*(xr[li]-xr[ri])/denom:0;
    const lag=bestLag+Math.max(-.5,Math.min(.5,frac));
    const separation=best>0?Math.max(0,Math.min(1,(best-Math.max(0,second))/best)):0;
    const toleranceMs=Math.min(subSweep?2:1,Math.max(.30,resolutionMs*.10));
    results.push({ms:lag/sr*1000,samples:lag,peak:best,separation,activeBins,bandwidthHz,resolutionMs,toleranceMs});
  }

  const full=results[0];
  if(!full)return null;
  const tol=full.toleranceMs;
  const checks=results.map(r=>({reliable:!!(r&&r.separation>=.30&&r.activeBins>=40&&r.bandwidthHz>=(subSweep?45:70)&&Math.abs(r.ms-full.ms)<=Math.max(tol,r.toleranceMs))}));
  const validChecks=checks.filter(c=>c.reliable).length;
  const agreeMs=results.filter((r,i)=>checks[i].reliable).map(r=>r.ms);
  const spreadMs=agreeMs.length>1?Math.max.apply(null,agreeMs)-Math.min.apply(null,agreeMs):0;
  const reliable=!!(full.separation>=.40&&full.activeBins>=60&&full.bandwidthHz>=(subSweep?45:70)&&validChecks>=2&&spreadMs<=tol);
  const confidence=Math.max(0,Math.min(1,full.separation*Math.min(1,full.activeBins/120)*Math.min(1,full.bandwidthHz/100)));
  return {
    ms:full.ms,samples:full.samples,confidence,reliable,stable:reliable,
    checks,validChecks,spreadMs,fullMs:full.ms,alternatives:[],maxDelayMs,
    activeBins:full.activeBins,bandwidthHz:full.bandwidthHz,resolutionMs:full.resolutionMs,method:'sweep',subSweep,uncertaintyMs:Math.max(spreadMs/2,full.resolutionMs*.1)
  };
}

// One capture is divided into three independent time windows. A result is only
// accepted when at least two windows agree within 0.20ms and the full capture
// points to the same arrival. This prevents a reflection or one bass cycle from
// silently becoming the system delay. Non-stationary excitation (a sweep) is
// routed to computeSweepDelay, and any signal type gets a full-capture rescue
// pass when the per-chunk path cannot lock.
function computeStableDelay(ref,mic,sr,options){
  options=options||{};
  const L=Math.min(ref.length,mic.length),maxDelayMs=Math.max(2,Math.min(100,Number(options.maxDelayMs)||50));
  const signalType=options.signalType||'auto';

  // A swept sine goes straight to the full-capture correlator.
  let sweepResult=null;
  if(signalType==='sweep'){
    sweepResult=computeSweepDelay(ref,mic,sr,{maxDelayMs,subSweep:!!options.subSweep});
    if(options.subSweep||sweepResult?.reliable)return sweepResult;
  }

  const full=computeDelay(ref,mic,sr,{maxDelayMs});
  const checks=[];
  const third=Math.floor(L/3);
  for(let i=0;i<3;i++){
    const start=i*third,end=i===2?L:(i+1)*third;
    checks.push(computeDelay(ref.subarray(start,end),mic.subarray(start,end),sr,{maxDelayMs}));
  }
  const valid=checks.filter(r=>r&&r.reliable).sort((a,b)=>a.ms-b.ms);

  let chunkResult;
  if(!valid.length){
    chunkResult=full?Object.assign({},full,{reliable:false,stable:false,checks,validChecks:0,spreadMs:Infinity}):null;
  }else{
    const medianMs=valid[Math.floor(valid.length/2)].ms;
    const spreadMs=valid.length>1?valid[valid.length-1].ms-valid[0].ms:Infinity;
    const fullAgrees=!!(full&&full.reliable&&Math.abs(full.ms-medianMs)<=.25);
    const stable=valid.length>=2&&spreadMs<=.20&&fullAgrees;
    const base=valid.reduce((best,r)=>Math.abs(r.ms-medianMs)<Math.abs(best.ms-medianMs)?r:best,valid[0]);
    const avgConfidence=valid.reduce((sum,r)=>sum+r.confidence,0)/valid.length;
    const confidence=Math.max(0,Math.min(1,avgConfidence*(stable?1:.55)));
    const alternatives=Array.from(new Set(valid.flatMap(r=>r.alternatives||[]).map(v=>Math.round(v*10)/10))).filter(v=>Math.abs(v-medianMs)>.5).slice(0,3);
    chunkResult=Object.assign({},base,{
      ms:medianMs,samples:medianMs*sr/1000,confidence,reliable:stable,stable,
      checks,validChecks:valid.length,spreadMs,fullMs:full?full.ms:null,alternatives,maxDelayMs,
      bandwidthHz:valid.reduce((sum,r)=>sum+(Number(r.bandwidthHz)||0),0)/valid.length,method:signalType==='noise'?'noise':(base.method||'noise')
    });
  }

  if(chunkResult&&chunkResult.reliable)return chunkResult;

  // Do not apply the sweep correlator to arbitrary music or an unknown external
  // source: a plausible-looking full-capture peak is not proof of a sweep.
  // For an explicitly selected sweep, preserve its diagnostics even on failure.
  if(signalType==='sweep'&&sweepResult)return sweepResult;
  return chunkResult;
}

function measureBusy(){
  return measState==='measuring' || areaState==='measuring' || tfState==='measuring'
      || dlyState==='measuring' || phMeasuring || tfWorkflowVerifying || tfTraceCapturePending || rt60State!=='idle';
}
function cancelTimedMeasurements(){
  if(phMeasureTimer){clearInterval(phMeasureTimer);phMeasureTimer=null;}phMeasuring=false;document.getElementById('xoverF')?.removeAttribute('disabled');
  delayCaptureCleanup?.();cancelTfWorkflowVerification();
  if(tfTraceCaptureTimer){clearTimeout(tfTraceCaptureTimer);tfTraceCaptureTimer=null;}tfTraceCapturePending=false;
  if(areaMeasureTimer){clearTimeout(areaMeasureTimer);areaMeasureTimer=null;}
  if(eqMeasureTimer){clearTimeout(eqMeasureTimer);eqMeasureTimer=null;}
  if(tfMeasureTimer){clearTimeout(tfMeasureTimer);tfMeasureTimer=null;}
  areaState='idle';areaAccum=null;areaFrames=0;
  measState='idle';measAccum=null;measFrames=0;
  tfState='idle';tfMic=null;tfRef=null;tfFrames=0;tfSweepAcquiring=false;
  if(typeof updateAreaMeasBtn==='function')updateAreaMeasBtn();
  if(typeof updateEqUI==='function')updateEqUI();
}
function unfreezeForMeasure(){
  if(!frozen) return;
  frozen=false; snapCurve=null;
  const fz=document.getElementById('freezeBtn'); if(fz){ fz.classList.remove('on'); fz.textContent="Freeze"; }
}
function measurePosition(){
  if(!running){ alert("First turn on the microphone."); return; }
  if(measureBusy()){ alert("Another measurement is active - wait for it to end."); return; }
  unfreezeForMeasure();
  const srcData = floatData;
  measAccum=new Float64Array(srcData.length); measFrames=0; measState='measuring';
  updateEqUI();
  eqMeasureTimer=setTimeout(()=>{
    eqMeasureTimer=null;if(!running||!audioCtx){measState='idle';updateEqUI();return;}
    const bins=measAccum.length, nyq=audioCtx.sampleRate/2, R6=Math.pow(2,1/6);
    const db=GEQ.map(fc=>10*Math.log10(binOverlapLinearPower(measAccum,fc/R6,fc*R6,nyq,measFrames)+1e-12));
    eqPositions.push({name:"Position "+(eqPositions.length+1), db}); measState='idle';
    computeAndShow(); updateEqUI(); renderEqList();
  },5000);
}
function renderEqList(){
  const box=document.getElementById('eqPosList'); if(!box) return;
  if(!eqPositions.length){ box.innerHTML=''; return; }
  box.innerHTML=eqPositions.map((p,i)=>
    '<div class="calRow"><input class="posName" data-i="'+i+'" value="'+escapeHtml(p.name||("Position "+(i+1)))+'">'+
    '<span class="del" data-del="'+i+"\" title=\"Delete location\">🗑</span></div>").join('');
  box.querySelectorAll('.posName').forEach(inp=>inp.addEventListener('change',function(){
    const i=+this.dataset.i; if(eqPositions[i]) eqPositions[i].name=this.value; }));
  box.querySelectorAll('[data-del]').forEach(b=>b.addEventListener('click',function(){
    const i=+this.dataset.del; eqPositions.splice(i,1);
    if(eqPositions.length) computeAndShow(); else { eqMarks=null; eqCurveData=null; document.getElementById('eqList').innerHTML=''; hideGeqDock(); }
    updateEqUI(); renderEqList();
  }));
}
function avgPositions(){
  if(!eqPositions.length) return null;
  const out=new Float32Array(GEQ.length);
  for(let k=0;k<GEQ.length;k++){ let p=0; for(const pos of eqPositions) p+=db2lin(pos.db[k]); out[k]=10*Math.log10(p/eqPositions.length+1e-12); }
  return out;
}
function bandDbFromBins(bd,fLo,fHi,nyq,bins){
  return binOverlapPowerDb(bd,fLo,fHi,nyq);
}
function computeAndShow(noModal){
  if(!eqPositions.length){ alert("Measure at least one location."); return; }
  const band=avgPositions();
  if(!band) return;
  const resp=GEQ.map((fc,k)=> band[k] - (micCal?micCalAt(fc):0));
  {
    const inBand=resp.filter((v,k)=>GEQ[k]>=63&&GEQ[k]<=8000);
    if(Math.max(...inBand) < -62){
      const box=document.getElementById('eqList');
      if(box) box.innerHTML="<div class=\"sub\" style=\"color:var(--warn)\">⚠ No measurement signal detected.<br>"+
        "<span style=\"color:var(--dim)\">Make sure pink noise is playing through the system and the microphone gain is open, and measure again.</span></div>";
      hideGeqDock();
      lastEqCorr=null; eqMarks=null; eqCurveData=null;
      return;
    }
  }
  const rel=relByLevel(resp);
  const corr=buildCorr(resp, rel);
  eqCurveData={freqs:GEQ.slice(), corr:corr.slice()};
  showGeqDock("Single-channel EQ correction");
  drawGEQ(document.getElementById('eqCurveCanvas'), GEQ, corr);
  lastEqCorr=corr;
  renderEqResult();
  if(!noModal) showModal(eqPanel);
}
// Fit six real parametric bell filters simultaneously. This is deliberately not
// a peak-picker or a conversion of the 31 graphic-EQ sliders.
function paramFromCorr(corr){
  const samples=GEQ.map((f,k)=>({f,target:corr[k]})).filter(s=>s.target!=null&&Number.isFinite(s.target)&&s.f>=eqMinFreq&&s.f<=eqMaxFreq);
  if(!samples.length)return [];
  const centers=GEQ.filter(f=>f>=eqMinFreq&&f<=eqMaxFreq),qs=[0.5,0.7,1,1.4,2,2.8,4,5.6,8,10];
  const bell=(f,fc,q)=>1/(1+Math.pow(2*q*Math.sinh(Math.LN2*Math.log2(f/fc)),2));
  const shape=(fc,q)=>samples.map(s=>bell(s.f,fc,q));
  const gainFor=(residual,sh,fc)=>{
    let dot=0,pow=0;for(let i=0;i<sh.length;i++){dot+=residual[i]*sh[i];pow+=sh[i]*sh[i];}
    let g=pow>1e-9?dot/pow:0;const lo=fc<160?-6:-4,hi=cutOnly?0:(fc>500?1.5:3);
    return Math.max(lo,Math.min(hi,g));
  };
  const error=(residual,sh,g)=>{let e=0;for(let i=0;i<sh.length;i++){const v=residual[i]-g*sh[i];e+=v*v;}return e;};
  const filters=[],prediction=new Array(samples.length).fill(0);
  for(let band=0;band<6;band++){
    const residual=samples.map((s,i)=>s.target-prediction[i]);let base=residual.reduce((n,v)=>n+v*v,0),best=null;
    for(const fc of centers)for(const q of qs){
      const sh=shape(fc,q),g=gainFor(residual,sh,fc);if(Math.abs(g)<0.35)continue;
      const e=error(residual,sh,g);if(!best||e<best.e)best={f:fc,q,gain:g,sh,e};
    }
    if(!best||base-best.e<0.35)break;
    filters.push(best);for(let i=0;i<prediction.length;i++)prediction[i]+=best.gain*best.sh[i];
  }
  // Coordinate-descent refinement lets every band move after the other bands exist.
  for(let pass=0;pass<3;pass++)for(let bi=0;bi<filters.length;bi++){
    const old=filters[bi],residual=samples.map((s,i)=>s.target-(prediction[i]-old.gain*old.sh[i]));let best=old,bestE=Infinity;
    for(const fc of centers)for(const q of qs){
      const sh=shape(fc,q),g=gainFor(residual,sh,fc),e=error(residual,sh,g);
      if(e<bestE){bestE=e;best={f:fc,q,gain:g,sh,e};}
    }
    for(let i=0;i<prediction.length;i++)prediction[i]+=best.gain*best.sh[i]-old.gain*old.sh[i];filters[bi]=best;
  }
  return filters.filter(s=>Math.abs(s.gain)>=0.5).map(s=>({f:s.f,gain:s.gain,q:s.q,type:s.gain<0?'cut':'boost'})).sort((a,b)=>a.f-b.f).slice(0,6);
}

function renderEqResult(){
  if(!lastEqCorr){ return; }
  const head="<div class=\"sub\" style=\"margin-bottom:6px; color:var(--text); font-weight:600;\">Target "+(targetMode==='house'?'House':"Flat")+
    (micCal?" · Active calibration":" · No calibration")+' · '+eqPositions.length+" Locations:</div>";
  const box=document.getElementById('eqList');
  box.innerHTML = head + (eqMode==='graphic' ? corrGridHtml(lastEqCorr, null) : corrParamHtml(lastEqCorr));
}

const rtPanel=document.getElementById('rtPanel'), rtStatus=document.getElementById('rtStatus');
safeOn('rtClose', 'click',closeModals);
safeOn('rtRange', 'input',e=>{
  rtRange=parseFloat(e.target.value);
  document.getElementById('rtRangeVal').textContent=rtRange+'dB';
  if(rt60Samples.length) analyzeRT60();
});
safeOn('rtLevel', 'input',e=>{
  rtLevel=parseInt(e.target.value,10);
  document.getElementById('rtLevelVal').textContent=rtLevel+'dB';
});
safeOn('rtRunBtn', 'click',startRT60);
safeOn('rtBtn', 'click',()=>{
  if(!running||!audioCtx){ alert("First turn on the microphone."); return; }
  showModal(rtPanel);
  { const c=document.getElementById('rtCanvas'); if(c) c.style.display='none'; }
  rtStatus.innerHTML="Adjust intensity, then click \"Start measurement\".";
});
function startRT60(){
  if(!running||!audioCtx){ alert("First turn on the microphone."); return; }
  if(measureBusy()){ alert("Another measurement is active - wait for it to end."); return; }
  unfreezeForMeasure();
  rt60State='arming';
  rtStatus.innerHTML="Preparing… playing pink noise";
  rt60PreviousGenerator={on:genOn,type:genType};
  genType='pink';setGenTypeUI('pink');genStart({preserveTfSync:true,autoSync:false,levelDb:rtLevel});
  const prevSmooth=analyser.smoothingTimeConstant; analyser.smoothingTimeConstant=0;

  rt60ArmTimer=setTimeout(()=>{
    rt60ArmTimer=null;if(rt60State!=='arming')return;
    rtStatus.innerHTML="Measuring decay…";
    rt60Samples=[]; rt60State='capture';
    const nyq=audioCtx.sampleRate/2;
    const bandEdges=RT_BANDS.map(fc=>{ const bins=floatData.length;
      let lo=Math.floor((fc/1.4142)/nyq*bins), hi=Math.ceil((fc*1.4142)/nyq*bins);
      return [Math.max(0,lo),Math.min(bins-1,hi)]; });
    if(rt60Timer) clearInterval(rt60Timer);
    rt60Timer=setInterval(()=>{
      if(rt60State!=='capture' || !analyser) return;
      analyser.getFloatTimeDomainData(timeData);
      let s2=0, N=Math.min(2048,timeData.length);
      for(let i=timeData.length-N;i<timeData.length;i++){ const v=timeData[i]; s2+=v*v; }
      analyser.getFloatFrequencyData(floatData);
      const bands=bandEdges.map(([lo,hi])=>{ let p=0; for(let i=lo;i<=hi;i++) p+=db2lin(floatData[i]); return 10*Math.log10(p+1e-12); });
      rt60Samples.push({t:performance.now(), db:20*Math.log10(Math.sqrt(s2/N)+1e-9), bands});
    },10);
    rt60CutTimer=setTimeout(()=>{
      rt60CutTimer=null;if(rt60State!=='capture')return;
      const t=audioCtx.currentTime;
      if(genGain){ try{ genGain.gain.cancelScheduledValues(t);
        genGain.gain.setValueAtTime(genGain.gain.value,t);
        genGain.gain.linearRampToValueAtTime(0,t+0.005);}catch(_){} }
      rt60CutT=performance.now();
      rt60FinishTimer=setTimeout(()=>{
        rt60FinishTimer=null;if(rt60State!=='capture')return;
        rt60State='idle'; 
        if(rt60Timer){ clearInterval(rt60Timer); rt60Timer=null; }
        analyser.smoothingTimeConstant=prevSmooth;
        restoreRt60Generator();
        analyzeRT60();
      },2500);
    },400);
  },1200);
}

const RT_BANDS=[125,250,500,1000,2000,4000];
function analyzeDecay(series, cutT, needRange){
  const pre=series.filter(x=>x.t<cutT);
  const steady = pre.length? pre.reduce((a,x)=>a+x.db,0)/pre.length : Math.max(...series.map(x=>x.db));
  const post=series.filter(x=>x.t>=cutT).map(x=>({t:(x.t-cutT)/1000, db:x.db}));
  if(post.length<10) return null;
  const tail=post.slice(-Math.max(5,Math.floor(post.length*0.25)));
  const noise=tail.reduce((a,x)=>a+x.db,0)/tail.length;
  const hi=steady-5, lo=noise+5;
  const reg=post.filter(x=>x.db<=hi && x.db>=lo);
  if(reg.length<5 || (hi-lo)<Math.min(8,needRange)) return {rt60:null, span:hi-lo, steady, noise, post};
  let n=reg.length, st=0,sd=0,std=0,stt=0;
  reg.forEach(p=>{ st+=p.t; sd+=p.db; std+=p.t*p.db; stt+=p.t*p.t; });
  const slope=(n*std - st*sd)/(n*stt - st*st);
  const intercept=(sd - slope*st)/n;
  const rt60=-60/slope;
  return { rt60:(slope<0 && rt60>0.05 && rt60<10)?rt60:null, span:hi-lo, steady, noise, post, slope, intercept };
}
function analyzeRT60(){
  const s=rt60Samples;
  if(s.length<20){ rtStatus.innerHTML="Measurement failed - only sampled "+s.length+" samples.<br><span style=\"font-size:11px;color:var(--dim)\">Make sure the microphone is active and try again.</span>"; return; }
  const bb=analyzeDecay(s.map(x=>({t:x.t,db:x.db})), rt60CutT, rtRange);
  if(!bb || bb.post.length<10){ rtStatus.innerHTML="Measurement failed — no decay captured."; return; }
  let bandsHtml='';
  if(s[0].bands){
    bandsHtml='<div class="tfGrid" style="margin-top:8px">';
    RT_BANDS.forEach((fc,bi)=>{
      const series=s.map(x=>({t:x.t, db:x.bands[bi]}));
      const r=analyzeDecay(series, rt60CutT, rtRange);
      const fStr=fc>=1000?(fc/1000)+'k':fc+'';
      const val=(r&&r.rt60)?r.rt60.toFixed(2)+"s":'—';
      const cls=(r&&r.rt60)?(r.rt60>0.8?'cut':(r.rt60<0.3?'off':'boost')):'off';
      bandsHtml+='<div class="tfItem '+cls+'"><span class="f">'+fStr+'Hz</span><span class="g">'+val+'</span></div>';
    });
    bandsHtml+='</div>';
  }
  if(bb.rt60){
    const approx=bb.span<rtRange;
    rtStatus.innerHTML='RT60 ≈ <b>'+bb.rt60.toFixed(2)+" s</b> <span style=\"font-size:11px;color:var(--dim)\">(broadband · range "+bb.span.toFixed(0)+'dB)</span>'+
      (approx?"<br><span style=\"font-size:10px;color:var(--warn)\">approximate — small decay range</span>":'')+bandsHtml;
    drawRTPlot(bb.post, bb.steady, bb.slope, bb.intercept);
  } else {
    rtStatus.innerHTML="There is no broadband decay to measure ("+(bb.span>0?bb.span.toFixed(0):'0')+'dB).'+
      "<br><span style=\"font-size:11px;color:var(--dim)\">Signal level: "+bb.steady.toFixed(0)+"dB · Background noise: "+bb.noise.toFixed(0)+'dB.<br>'+
      (bb.steady-bb.noise<15?"Increase PA volume (signal too close to background noise).":"Reduce Required decay range.")+'</span>'+bandsHtml;
    drawRTPlot(bb.post, bb.steady, null, 0);
  }
}
function drawRTPlot(post, steady, slope, intercept){
  const c=document.getElementById('rtCanvas'); if(!c) return;
  c.style.display='block';
  const x=c.getContext('2d');
  const W=c.width, H=c.height; x.clearRect(0,0,W,H);
  const tMax=Math.max(0.5, post.length?post[post.length-1].t:1);
  const dbMin=steady-65, dbMax=steady+3;
  const X=t=>t/tMax*W, Y=db=>H-(db-dbMin)/(dbMax-dbMin)*H;
  x.strokeStyle=sunMode?'#cbd5e1':'#2b3646'; x.fillStyle=sunMode?'#475569':'#8b97a5'; x.font="9px Arial";
  for(let d=0;d>=-60;d-=10){ const yy=Y(steady+d); x.globalAlpha=.5;
    x.beginPath();x.moveTo(0,yy);x.lineTo(W,yy);x.stroke(); x.globalAlpha=1; x.fillText(d+'dB',2,yy-2); }
  x.strokeStyle='#2f9bff'; x.lineWidth=1.5; x.beginPath();
  post.forEach((p,i)=>{ i?x.lineTo(X(p.t),Y(p.db)):x.moveTo(X(p.t),Y(p.db)); }); x.stroke();
  if(slope!=null){
    x.strokeStyle='#00f590'; x.lineWidth=2; x.setLineDash([5,3]); x.beginPath();
    x.moveTo(X(0),Y(intercept)); x.lineTo(X(tMax),Y(intercept+slope*tMax)); x.stroke(); x.setLineDash([]);
  }
}
function setRtaResolution(value){
  const allowed=[3,6,12,24,48];
  const requested=parseInt(value,10);
  const bpo=allowed.reduce((best,n)=>Math.abs(n-requested)<Math.abs(best-requested)?n:best,6);
  const slider=document.getElementById('res');if(slider)slider.value=String(bpo);
  document.getElementById('resVal').textContent='1/'+bpo+" octave";
  buildBands(bpo);
  prefSet('rta_res', bpo);
  v3UpdateStatus();
  const ioSelect=document.getElementById('v52ResSelect');if(ioSelect)ioSelect.value=String(bpo);
  document.querySelectorAll('#v3ResMenu button').forEach(btn=>btn.classList.toggle('on',parseInt(btn.dataset.bpo,10)===bpo));
  document.querySelectorAll('[data-display-bpo]').forEach(btn=>{const on=parseInt(btn.dataset.displayBpo,10)===bpo;btn.classList.toggle('on',on);btn.setAttribute('aria-pressed',String(on));});
  return bpo;
}
document.querySelectorAll('[data-display-bpo]').forEach(btn=>btn.addEventListener('click',()=>{setRtaResolution(btn.dataset.displayBpo);v3Toast("Resolution: 1/"+curBpo+" octave");}));
safeOn('res', 'input',e=>{
  setRtaResolution(e.target.value);
});
safeOn('v3ResChip','click',e=>{
  e.stopPropagation();
  const menu=document.getElementById('v3ResMenu');if(!menu)return;
  const open=!menu.classList.contains('open');menu.classList.toggle('open',open);e.currentTarget.setAttribute('aria-expanded',open?'true':'false');
  menu.querySelectorAll('button').forEach(btn=>btn.classList.toggle('on',parseInt(btn.dataset.bpo,10)===curBpo));
});
document.querySelectorAll('#v3ResMenu button').forEach(btn=>btn.addEventListener('click',e=>{
  e.stopPropagation();setRtaResolution(btn.dataset.bpo);
  const menu=document.getElementById('v3ResMenu');if(menu)menu.classList.remove('open');
  const chip=document.getElementById('v3ResChip');if(chip)chip.setAttribute('aria-expanded','false');
  v3Toast("RTA Resolution: 1/"+curBpo+" octave");
}));
document.addEventListener('click',()=>{
  const menu=document.getElementById('v3ResMenu');if(menu)menu.classList.remove('open');
  const chip=document.getElementById('v3ResChip');if(chip)chip.setAttribute('aria-expanded','false');
});
function setFft(n){
  if(measureBusy()){alert("FFT cannot be changed while measurement is active.");return;}
  const supported=(window.GAL&&window.GAL.config&&window.GAL.config.supportedFft)||[8192,16384,32768];
  n=parseInt(n,10);
  fftSize=supported.includes(n)?n:16384;
  window.GalMultiInput?.setFFT(fftSize);
  const hadAlignment=!!(phaseSub||phaseTop);
  configureTfFft(fftSize);
  if(hadAlignment)clearSubTopSnapshots("FFT resolution changed — measure sub and top again.");
  if(tfDelayReady)syncTfWorkflowUi("<b>FFT resolution changed:</b> Perform TF verification again",'warn');
  setTimeout(v3UpdateStatus,0);
  if(analyser){
    analyser.fftSize=fftSize; analyserRef.fftSize=fftSize;
    floatData=new Float32Array(analyser.frequencyBinCount);
    floatDataRef=new Float32Array(analyserRef.frequencyBinCount);
    timeData=new Float32Array(analyser.fftSize);
    timeDataRef=new Float32Array(analyserRef.fftSize);
    _pfx=null; _pfxRef=null; avgBuf.fill(NaN); _lastRtaSmoothTime=0;
  }
  setRtaResolution(curBpo);
}
document.querySelectorAll('#fftSeg button').forEach(b=>b.addEventListener('click',function(){
  document.querySelectorAll('#fftSeg button').forEach(x=>x.classList.remove('on'));
  this.classList.add('on'); setFft(parseInt(this.dataset.n,10)); prefSet('rta_fft', this.dataset.n);
}));
safeOn('mRta', 'click',()=>{setMode('rta'); if(typeof v5SetTab==='function')v5SetTab('analysis');});
safeOn('mSpec', 'click',()=>{setMode('spec'); if(typeof v5SetTab==='function')v5SetTab('analysis');});
safeOn('tfOverlayHdr', 'click',()=>setTfOverlay(!tfOverlay));
function setAlign(on){
  if(on){closeModals();analysisView='tf';document.body.classList.remove('overview-mode');document.getElementById('overviewToggle')?.classList.remove('on');syncAnalysisView();}
  alignOn=on;
  const bar=document.getElementById('alignBar');
  if(bar){bar.classList.toggle('show',on);bar.classList.toggle('open',on);bar.classList.toggle('expanded',on&&innerWidth>=1000);}
  document.getElementById('alignBtn')?.classList.toggle('on',on);
  const stage=document.getElementById('stage');
  if(stage){stage.style.setProperty('--bar-h','0px');stage.classList.remove('bar-open');}
  updateMeasureDockHeight();
}
safeOn('alignBtn','click',()=>setAlign(!alignOn));
safeOn('alignClose','click',()=>setAlign(false));
function syncAudioToggle(){
  const button=document.getElementById('uiLivePill');if(!button)return;
  button.classList.toggle('ready',running);button.setAttribute('aria-pressed',String(running));
  button.title=running?'Stop audio input':'Start audio input';button.setAttribute('aria-label',button.title);
  const text=document.getElementById('uiReadyText');if(text)text.textContent=running?'Stop audio':'Start audio';
}
safeOn('uiLivePill','click',async()=>{
  const button=document.getElementById('uiLivePill');button.disabled=true;
  try{if(running)await stop();else await start();}finally{button.disabled=false;syncAudioToggle();}
});
safeOn('startBtn', 'click',()=>start());
safeOn('stopBtn', 'click',resetSession);
function resetSession(){
  cancelManagedSourceRun(true);
  cancelTimedMeasurements();
  if(audioCtx && audioCtx.state==='suspended') audioCtx.resume();
  resetTfAutoDelay();
  const tr = stream && stream.getAudioTracks && stream.getAudioTracks()[0];
  if(running && (!tr || tr.readyState==='ended')){ stop().then(()=>start()); return; }
  peaks.fill(0); avgBuf.fill(0); snapCurve=null; frozen=false;
  abA=null; abB=null; abView='off';
  { const a=document.getElementById('abCapA'); if(a){ a.classList.remove('on'); a.textContent="Capture Before (A)"; } }
  { const b=document.getElementById('abCapB'); if(b){ b.classList.remove('on'); b.textContent="Capture After (B)"; } }
  refCurve=null;
  { const rc=document.getElementById('refCurveBtn'); if(rc){ rc.classList.remove('on'); rc.textContent="Save Before"; } }
  const fz=document.getElementById('freezeBtn'); fz.classList.remove('on'); fz.textContent="Freeze";
  eqPositions=[]; eqMarks=null; eqCurveData=null; lastEqCorr=null;
  { const pl=document.getElementById('eqPosList'); if(pl) pl.innerHTML=''; const el=document.getElementById('eqList'); if(el) el.innerHTML=''; }
  document.getElementById('eqList').innerHTML=''; hideGeqDock();
  updateEqUI();
  areas=[]; renderAreaList();
  document.getElementById('areaEqCanvas').style.display='none';
  document.getElementById('areaEqList').innerHTML='';
  tfResult=null; tfTraces=[]; renderTfTraceLegend(); document.getElementById('tfGeqList').innerHTML='';
  document.getElementById('tfCanvas').style.display='none';
  resetDelay();
  fbTrack.clear(); fbPanel.innerHTML='';
  leqSumP=0; leqN=0; splMax=-120; lvlPeak=-120;
  targetMode='flat'; document.querySelectorAll('.tgtSeg button').forEach(b=>b.classList.toggle('on', b.dataset.t==='flat'));
  weightMode='Z'; const wb=document.getElementById('wgtBtn'); wb.textContent='dBZ'; wb.classList.remove('on'); document.getElementById('wLbl').textContent='Z';
  if(viewMin!==FMIN||viewMax!==FMAX){ viewMin=FMIN; viewMax=FMAX; buildBands(curBpo); document.getElementById('zoomBtn').style.display='none'; }
  if(genOn) genStop();
  closeModals();
}

function setMode(m){
  const prevMode=mode;mode=m;
  if(m==='spec'&&prevMode!=='spec'&&!(frozen||performance.now()-wf3d.lastCapture<Math.max(500,wf3d.intervalMs*3)))resetWaterfallResonances();
  document.getElementById('mRta').classList.toggle('on',m==='rta');
  document.getElementById('mSpec').classList.toggle('on',m==='spec');
  if(m==='spec')analysisView='spec';
  else if(analysisView==='spec')analysisView='rta';
  syncAnalysisView();
  if(specCtx){
    specCtx.fillStyle=sunMode ? '#f8fafc' : '#0d1117';
    specCtx.fillRect(0,0,specCanvas.width,specCanvas.height);
  }
}

function buildWeighting(nyquist,bins){
  weightA=new Float32Array(bins); weightC=new Float32Array(bins);
  for(let i=0;i<bins;i++){
    const f=i*nyquist/bins, f2=f*f;
    const ra=(12194**2*f2*f2)/((f2+20.6**2)*Math.sqrt((f2+107.7**2)*(f2+737.9**2))*(f2+12194**2));
    weightA[i]= f>0 ? 20*Math.log10(ra)+2.00 : -120;
    const rc=(12194**2*f2)/((f2+20.6**2)*(f2+12194**2));
    weightC[i]= f>0 ? 20*Math.log10(rc)+0.06 : -120;
  }
}

window.addEventListener('gal-input-discontinuity',event=>{
  const message=event.detail?.message||'Audio delivery was interrupted. Input is recovering; repeat this measurement.';
  const interruptedMeasurement=measureBusy();
  cancelTimedMeasurements();resetTfAutoDelay();
  if(!interruptedMeasurement)return;
  const status=document.getElementById('dlyStatus');if(status)status.textContent=message;
  errBox.textContent=message;errBox.style.display='block';v3Toast(message);
});
function galInputDevices(){return window.GalNativeInput ? window.GalNativeInput.listDevices() : navigator.mediaDevices.enumerateDevices();}
function start(deviceId){
  const request=deviceId===undefined?activeInId:deviceId;
  const operation=audioTransition.then(async()=>{
    if(running&&request===activeInId&&stream?.getAudioTracks()[0]?.readyState==='live')return;
    if(audioCtx||running)await stopInput();
    await startInput(request);
  });audioTransition=operation.catch(()=>{});return operation;
}
async function startInput(deviceId){
  errBox.style.display='none';
  // Compensation is valid only for the current physical routing.
  resetTfAutoDelay();
  resetDistanceCalibration();
  try{
    if(deviceId===undefined)deviceId=activeInId;
    const audio = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: { ideal: Number(document.getElementById('multiInputRequested')?.value) || 8 }
    };
    if(deviceId && typeof deviceId === 'string') audio.deviceId = { exact: deviceId };
    activeInId = deviceId || '';
    
    if(window.GalNativeInput){
      audioCtx = new (window.AudioContext || window.webkitAudioContext)({latencyHint:'interactive'});
      if(audioCtx.state==='suspended')await audioCtx.resume();
      const capture=await window.GalNativeInput.open(audioCtx,deviceId);
      stream=capture.stream;source=capture.source;
    }else{
      stream = await navigator.mediaDevices.getUserMedia({ audio });
      audioCtx = new (window.AudioContext || window.webkitAudioContext)({latencyHint:'interactive'});
    }
    
    if(outSinkId && typeof audioCtx.setSinkId === 'function'){ 
      try{ await audioCtx.setSinkId(outSinkId); }catch(_){} 
    }
    if(audioCtx.state === 'suspended') await audioCtx.resume();
    try {
      await audioCtx.audioWorklet.addModule('recorder-worklet.js');
      workletReady=true;
    } catch(err) {
      workletReady=false;
      console.warn('AudioWorklet failed to load.', err);
    }

    if(!stream.native) source = audioCtx.createMediaStreamSource(stream);
    // Keep interface channels independent. "speakers" interpretation may
    // up-mix a mono browser stream into two identical channels.
    source.channelCountMode = 'max';
    source.channelInterpretation = 'discrete';

    const track = stream.getAudioTracks()[0];
    track.addEventListener('ended',async()=>{
      if(!running) return;
      const nativeError=track.nativeError;
      if(stream?.native)await stop();
      errBox.style.display='block';
      errBox.textContent=nativeError||"The input source is disconnected. Reconnect and click \"Reset Session\".";
    });
    const settings = track.getSettings ? track.getSettings() : {};
    chReceived = Number(settings.channelCount) || 1;
    const requestField=document.getElementById('multiInputRequested')?.closest('.v52Field');if(requestField){requestField.hidden=!!stream.native;requestField.style.display=stream.native?'none':'';}
    const nativeInfo=document.getElementById('nativeInputInfo');if(nativeInfo)nativeInfo.textContent=stream.native ? 'Core Audio · '+stream.info.name+' · '+chReceived+' independent channels' : 'Browser audio input';
    const isSafari=/^((?!chrome|android|crios|fxios).)*safari/i.test(navigator.userAgent);
    const ci = document.getElementById('chCount');
    if(ci){
      if(chReceived>=2){ ci.textContent="Channels: "+chReceived+" active"; ci.style.color='#39d98a'; }
      else { ci.innerHTML="Channels: 1 ⚠ Mono — no channel 2"+(!isSafari?" · For channel 2 use Safari":''); ci.style.color='var(--hot)'; }
    }

    analyser = audioCtx.createAnalyser();
    analyser.fftSize = fftSize;
    analyser.smoothingTimeConstant = 0;
    analyser.minDecibels = -100; 
    analyser.maxDecibels = -10;

    // Keep a dormant reference analyser for existing rendering/measurement code.
    // Connect it only to an explicitly assigned, reported input channel.
    analyserRef = audioCtx.createAnalyser();
    analyserRef.fftSize = fftSize;
    analyserRef.smoothingTimeConstant = 0;
    analyserRef.minDecibels = -100;
    analyserRef.maxDecibels = -10;

    analyserMeter = audioCtx.createAnalyser();
    analyserMeter.fftSize = 2048;

    const receivedChannels = Math.max(1, Math.min(32, chReceived));
    // Stream-source channelCount does not constrain its output. A discrete gain
    // explicitly drops channels that are not present in the device metadata.
    const captureSource = source;
    source = audioCtx.createGain();
    source.channelCount = receivedChannels;
    source.channelCountMode = 'explicit';
    source.channelInterpretation = 'discrete';
    captureSource.connect(source);
    // Keep the capture graph rendering between measurements, without playback.
    inputKeepAlive=audioCtx.createGain();inputKeepAlive.gain.value=0;
    source.connect(inputKeepAlive);inputKeepAlive.connect(audioCtx.destination);
    if(stream.native&&stream.info.outputReference){measChannel=0;refChannel=1;referenceExplicitlyNone=false;}
    measChannel = Math.max(0, Math.min(measChannel, receivedChannels - 1));
    if(receivedChannels < 2 || refChannel >= receivedChannels) refChannel = -1;
    if(receivedChannels>1 && refChannel<0 && !referenceExplicitlyNone)refChannel=measChannel===0?1:0;
    if(refChannel === measChannel) refChannel = receivedChannels > 1 ? (measChannel === 0 ? 1 : 0) : -1;
    v52RefDbfs = -120; v52RefPeakDbfs = -120;
    document.body.classList.toggle('reference-unassigned', refChannel < 0);
    document.getElementById('dlyL1').textContent=(stream?.info?.outputReference?stream.info.labels[0]:'Input '+(measChannel+1))+' · MIC';
    document.getElementById('dlyL2').textContent=refChannel < 0 ? 'REF · Not assigned' : stream?.info?.outputReference?stream.info.labels[1]:'Input '+(refChannel+1)+' · REF';
    for(const [id,selected] of [['v52MeasSelect',measChannel],['v52RefSelect',refChannel]]){
      const select=document.getElementById(id);if(!select)continue;
      select.replaceChildren();
      if(id === 'v52RefSelect'){
        const none=document.createElement('option');none.value='-1';none.textContent='None';select.append(none);
      }
      for(let channel=0;channel<receivedChannels;channel++){
        const option=document.createElement('option');option.value=String(channel);option.textContent=stream.native ? stream.info.labels[channel] : 'Input '+(channel+1);
        if(id === 'v52RefSelect' && channel === measChannel) option.disabled=true;
        select.append(option);
      }
      select.value=String(selected);
    }
    window.GalMultiInput?.start(audioCtx,source,receivedChannels,fftSize);
    const splitter = audioCtx.createChannelSplitter(receivedChannels);
    splitter.channelInterpretation = 'discrete';
    source.connect(splitter);

    splitter.connect(analyser, measChannel);
    if(refChannel >= 0) splitter.connect(analyserRef, refChannel);
    // The main meter must follow the selected measurement input, not a
    // stereo down-mix that can make an empty channel look active.
    splitter.connect(analyserMeter, measChannel);

    floatData = new Float32Array(analyser.frequencyBinCount);
    floatDataRef = new Float32Array(analyserRef.frequencyBinCount);
    timeData = new Float32Array(analyser.fftSize);
    timeDataRef = new Float32Array(analyserRef.fftSize);
    timeDataMeter = new Float32Array(analyserMeter.fftSize);
    
    buildWeighting(audioCtx.sampleRate / 2, analyser.frequencyBinCount);
    resize();
    peaks.fill(0); fbTrack.clear(); fbPanel.innerHTML = ''; lvlPeak = -120;
    leqSumP = 0; leqN = 0; splMax = -120;
    smoothedDbfs = -120;
    avgBuf.fill(NaN);refAvgBuf.fill(NaN);rtaVisualDb.fill(NaN);rtaRefVisualDb.fill(NaN);_lastRtaSmoothTime=0;
    running = true; idle.style.display = 'none'; dot.classList.add('live'); v3UpdateStatus();
    meterEl.style.display = 'flex'; document.getElementById('stats').style.display = 'flex';
    document.getElementById('stopBtn').style.display = '';
    populateInputs();
    draw();
  } catch(e) {
    await window.GalNativeInput?.stop();
    if(audioCtx && window.GalNativeInput)await audioCtx.close().catch(()=>{});
    errBox.style.display = 'block';
    errBox.textContent = window.GalNativeInput ? "Unable to start Core Audio: "+(e.message || e.name) : "Unable to access microphone: " + (e.message || e.name) + ". Allow microphone access and open the app over HTTPS.";
  }
}

let userPickedIn=false, userPickedOut=false;
async function populateInputs(){
  try{
    const devs=await galInputDevices();
    const ins=devs.filter(d=>d.kind==='audioinput');
    const sel=document.getElementById('inSel');
    sel.innerHTML='';
    { const o=document.createElement('option'); o.value=''; o.textContent="System default"; sel.appendChild(o); }
    ins.forEach((d,i)=>{
      if(d.deviceId==='default'||d.deviceId==='') return;
      const o=document.createElement('option');
      o.value=d.deviceId; o.textContent=d.label||("microphone "+(i+1));
      sel.appendChild(o);
    });
    sel.value = userPickedIn ? (activeInId||'') : '';

    const outs=devs.filter(d=>d.kind==='audiooutput');
    const osel=document.getElementById('outSel');
    osel.innerHTML='';
    { const o=document.createElement('option'); o.value=''; o.textContent="System default"; osel.appendChild(o); }
    outs.forEach((d,i)=>{
      if(d.deviceId==='default'||d.deviceId==='') return;
      const o=document.createElement('option');
      o.value=d.deviceId; o.textContent=d.label||("output "+(i+1));
      osel.appendChild(o);
    });
    osel.value = userPickedOut ? (outSinkId||'') : '';
  }catch(e){}
}
let outSinkId=null;
async function applyOutput(deviceId){
  outSinkId=deviceId;
  try{
    if(audioCtx && typeof audioCtx.setSinkId==='function'){ await audioCtx.setSinkId(deviceId||''); return true; }
  }catch(e){}
  return false;
}
safeOn('outSel', 'change',async e=>{
  userPickedOut = e.target.value!=='';
  const ok=await applyOutput(e.target.value);
  if(!ok) alert("The browser does not support selecting an output port. Set the output in macOS: Settings → Sound → Output.");
});

async function switchInput(deviceId){
  if(!running) return;
  await stop();
  await start(deviceId);
}

function stop(){const operation=audioTransition.then(stopInput);audioTransition=operation.catch(()=>{});return operation;}
async function stopInput(){
  cancelManagedSourceRun(true);
  cancelTimedMeasurements();
  running=false; await window.GalNativeInput?.stop(); v52RefDbfs=-120; v52RefPeakDbfs=-120; window.GalMultiInput?.dispose(); if(raf) cancelAnimationFrame(raf);
  resetTfAutoDelay();
  resetDistanceCalibration();
  if(rt60Timer){ clearInterval(rt60Timer); rt60Timer=null; }
  if(rt60ArmTimer){clearTimeout(rt60ArmTimer);rt60ArmTimer=null;}if(rt60CutTimer){clearTimeout(rt60CutTimer);rt60CutTimer=null;}if(rt60FinishTimer){clearTimeout(rt60FinishTimer);rt60FinishTimer=null;}
  rt60State='idle'; measState='idle'; areaState='idle'; dlyState='idle';
  analyserRef=null; floatDataRef=null; tfState='idle'; eqCurveData=null;
  genSrc=null; genOsc=null; genGain=null; genOn=false;
  const gb=document.getElementById('genOnBtn'); if(gb){gb.classList.remove('on');gb.textContent="▶ Start signal";}
  if(inputKeepAlive){inputKeepAlive.disconnect();inputKeepAlive=null;}
  if(stream) stream.getTracks().forEach(t=>t.stop());
  if(audioCtx&&audioCtx.state!=='closed') await audioCtx.close();
  audioCtx=null;stream=null;source=null;analyser=null;
  dot.classList.remove('live'); idle.style.display='flex';
  document.getElementById('stopBtn').style.display='none';
  meterEl.style.display='none'; document.getElementById('stats').style.display='none';
  peakHzEl.textContent='—'; fbPanel.innerHTML='';
  ctx.clearRect(0,0,cv.clientWidth,cv.clientHeight);
}

function norm(db){ return Math.max(0,Math.min(1,(db-floorDb)/(ceilDb-floorDb))); }
function binOverlapPowerDb(data,fLo,fHi,nyquist){
  const bins=data.length, binHz=nyquist/bins;
  const lo=Math.max(0,fLo), hi=Math.min(nyquist,fHi);
  if(!(hi>lo)) return -120;
  const first=Math.max(0,Math.floor(lo/binHz-0.5));
  const last=Math.min(bins-1,Math.ceil(hi/binHz-0.5));
  let power=0;
  for(let i=first;i<=last;i++){
    const binLo=Math.max(0,(i-0.5)*binHz), binHi=Math.min(nyquist,(i+0.5)*binHz);
    const overlap=Math.max(0,Math.min(hi,binHi)-Math.max(lo,binLo));
    if(overlap>0 && Number.isFinite(data[i])) power+=db2lin(data[i])*(overlap/binHz);
  }
  return 10*Math.log10(power+1e-12);
}
function binOverlapLinearPower(linearData,fLo,fHi,nyquist,divisor){
  const bins=linearData.length,binHz=nyquist/bins;
  const lo=Math.max(0,fLo),hi=Math.min(nyquist,fHi);
  if(!(hi>lo))return 0;
  const first=Math.max(0,Math.floor(lo/binHz-.5));
  const last=Math.min(bins-1,Math.ceil(hi/binHz-.5));
  let power=0;divisor=Math.max(1,divisor||1);
  for(let i=first;i<=last;i++){
    const binLo=Math.max(0,(i-.5)*binHz),binHi=Math.min(nyquist,(i+.5)*binHz);
    const overlap=Math.max(0,Math.min(hi,binHi)-Math.max(lo,binLo));
    if(overlap>0&&Number.isFinite(linearData[i]))power+=(linearData[i]/divisor)*(overlap/binHz);
  }
  return power;
}
function calibratedResponseDb(db,f){ return db-(micCal?micCalAt(f):0); }
function rtaTimeConstant(){
  const s=Math.max(0,Math.min(.98,parseFloat(document.getElementById('smooth')?.value)||0));
  const base=s<=0?0:(.02+.60*s*s)*Math.min(1,rtaResponseMs/420);
  if(!avgOn) return Math.max(base,rtaResponseMs/1000);
  const preset=Math.max(.5,Math.min(.995,avgAlpha));
  const extra=-1/30/Math.log(preset);
  return Math.max(base,rtaResponseMs/1000,extra);
}
function smoothBandDb(index,nextDb,alpha,history=avgBuf){
  const nextPower=db2lin(nextDb), previous=history[index];
  const power=Number.isFinite(previous)?previous*alpha+nextPower*(1-alpha):nextPower;
  history[index]=power;
  return 10*Math.log10(power+1e-12);
}
// Presentation-only ballistics: keep measured/exported band levels unchanged.
function smoothRtaVisualDb(previous,nextDb,dt,frequency,responseMs){
  if(!Number.isFinite(previous))return nextDb;
  const delta=nextDb-previous;
  const lowFrequencyWeight=Math.max(0,Math.min(1,Math.log2(250/Math.max(20,frequency))/Math.log2(250/20)));
  const speed=Math.max(.5,Math.min(1.4,Math.sqrt(responseMs/420)));
  let tau=(delta>0?.07+.09*lowFrequencyWeight:.18+.14*lowFrequencyWeight)*speed;
  // Large level changes must remain obvious; suppress small frame-to-frame jitter.
  if(Math.abs(delta)>6)tau=Math.min(tau,delta>0?.045:.09);
  return previous+delta*(1-Math.exp(-Math.max(0,dt)/tau));
}
function heat(t){
  t=Math.max(0,Math.min(1,t));
  const r=Math.round(255*Math.max(0,Math.min(1,1.3*t-0.35)));
  const g=Math.round(255*Math.max(0,Math.min(1,1.1*t-0.05)));
  const b=Math.round(255*Math.max(0,Math.min(1,0.30+0.70*t)));
  return 'rgb('+r+','+g+','+b+')';
}
function fLabel(f){return f>=1000?(f%1000?(f/1000).toFixed(1):f/1000)+'k':''+f;}

const SHARED_FREQUENCY_TICKS=[20,31.5,50,100,200,500,1000,2000,5000,10000,20000];
function drawSharedFrequencyAxis(W,plotH,xForFreq){
  const lo=ISO[0],hi=ISO[BANDS-1],y=Math.max(12,plotH-6);
  ctx.save();ctx.direction='ltr';ctx.textAlign='center';ctx.textBaseline='alphabetic';
  ctx.font="700 10px Arial";
  SHARED_FREQUENCY_TICKS.filter(f=>f>=lo&&f<=hi).forEach(f=>{
    const x=Math.max(14,Math.min(W-14,xForFreq(f))),label=fLabel(f);
    ctx.lineWidth=3.5;ctx.lineJoin='round';
    ctx.strokeStyle=sunMode?'rgba(248,250,252,.94)':'rgba(3,11,16,.94)';ctx.strokeText(label,x,y);
    ctx.fillStyle=sunMode?'#475569':'#aebbc6';ctx.fillText(label,x,y);
    ctx.strokeStyle=sunMode?'rgba(71,85,105,.45)':'rgba(174,187,198,.42)';ctx.lineWidth=1;
    ctx.beginPath();ctx.moveTo(x,plotH-3);ctx.lineTo(x,plotH);ctx.stroke();
  });
  ctx.restore();
}

function updateInputLevel(){
  if(!analyserMeter) return;
  analyserMeter.getFloatTimeDomainData(timeDataMeter);
  const dbfs = levelDb(timeDataMeter);

  const now=performance.now();
  const dt=meterUpdateAt?Math.min(.25,Math.max(.001,(now-meterUpdateAt)/1000)):1/60;
  meterUpdateAt=now;
  const tau=dbfs>smoothedDbfs?(dbfs-smoothedDbfs>6?.012:.045):.34;
  smoothedDbfs+=(dbfs-smoothedDbfs)*(1-Math.exp(-dt/tau));
  if(smoothedDbfs>lvlPeak || now-lvlPeakT>1500){ lvlPeak=smoothedDbfs; lvlPeakT=now; }
  const pct=v=>Math.max(0,Math.min(100,(v+60)/60*100));
  meterFill.style.width=pct(smoothedDbfs)+'%';
  meterPeak.style.insetInlineStart=pct(lvlPeak)+'%';
  if(now-meterTextAt>=50){
    meterTextAt=now;
    if(meterUnit==='SPL') meterVal.textContent=(smoothedDbfs+calib).toFixed(0)+' dB SPL≈';
    else meterVal.textContent=smoothedDbfs.toFixed(1)+' dBFS';
  }

}
function updateLevel(){
  const w = weightMode==='A'?weightA : weightMode==='C'?weightC : null;
  let p=0;
  for(let i=1;i<floatData.length;i++){
    const wdb = w ? w[i] : 0;
    if(wdb<-100) continue;
    p += db2lin(floatData[i]+wdb);
  }
  const lvl = 10*Math.log10(p+1e-12) + calib;
  if(!frozen){ leqSumP += p; leqN++; if(lvl>splMax) splMax=lvl; }
  const leq = 10*Math.log10(leqSumP/Math.max(1,leqN)+1e-12) + calib;
  const unit = calib>0 ? ' dB'+weightMode : '';
  const fmt=x=>x.toFixed(1)+unit;
  document.getElementById('splNow').textContent=fmt(lvl);
  document.getElementById('splLeq').textContent=fmt(leq);
  document.getElementById('splMax').textContent=fmt(splMax);
}

let _lastDraw=0;
function draw(){
  raf=requestAnimationFrame(draw);
  const now=performance.now();
  updateInputLevel();
  v52UpdateLiveMeters();
  if(now-_lastDraw < 32) return;
  _lastDraw=now;
  updateSignalTint();
  if(!frozen) analyser.getFloatFrequencyData(floatData);
  if(measState==='measuring' && measAccum){
    const srcData = floatData;
    for(let i=0;i<srcData.length;i++) measAccum[i]+=db2lin(srcData[i]);
    measFrames++;
  }
  if(areaState==='measuring' && areaAccum){
    const srcData = floatData;
    for(let i=0;i<srcData.length;i++) areaAccum[i]+=db2lin(srcData[i]);
    areaFrames++;
  }
  if(analyserRef && floatDataRef && (tfState==='measuring' || tfPanel.classList.contains('open'))){
    analyserRef.getFloatFrequencyData(floatDataRef);
    if(tfState==='measuring' && tfMic){
      const mic = tfSwap? floatDataRef : floatData;
      const ref = tfSwap? floatData : floatDataRef;
      for(let i=0;i<tfMic.length;i++){
        tfMic[i]+=db2lin(mic[i]);
        tfRef[i]+=db2lin(ref[i]);
      }
      tfFrames++;
    }
    if(tfPanel.classList.contains('open')) updateTfLevels();
  }
  if(analyserRef && floatDataRef && dlyPanel.classList.contains('open')){
    analyser.getFloatTimeDomainData(timeData);
    if(!timeDataRef || timeDataRef.length!==analyserRef.fftSize) timeDataRef=new Float32Array(analyserRef.fftSize);
    analyserRef.getFloatTimeDomainData(timeDataRef);
    setGain('dlyMic', levelDb(timeData,2048));
    setGain('dlyRef', levelDb(timeDataRef,2048));
  }
  if(eqPanel.classList.contains('open')){
    analyser.getFloatTimeDomainData(timeData);
    const targetData = timeData;
    setGainEl(document.getElementById('eqMicFill'), document.getElementById('eqMicGain'), levelDb(targetData,2048));
  }
  if(areaPanel.classList.contains('open')){
    analyser.getFloatTimeDomainData(timeData);
    setGainEl(document.getElementById('areaMicFill'), document.getElementById('areaMicGain'), levelDb(timeData,2048));
  }
  if(genPanel.classList.contains('open')){
    analyser.getFloatTimeDomainData(timeData);
    const micDb=levelDb(timeData,2048);
    setGainEl(document.getElementById('gainMicFill'), document.getElementById('gainMicGain'), micDb);
    if(analyserRef){
      if(!timeDataRef||timeDataRef.length!==analyserRef.fftSize)timeDataRef=new Float32Array(analyserRef.fftSize);
      analyserRef.getFloatTimeDomainData(timeDataRef);
      setGainEl(document.getElementById('gainRefFill'),document.getElementById('gainRefGain'),levelDb(timeDataRef,2048));
    }else{
      const refFill=document.getElementById('gainRefFill'),refGain=document.getElementById('gainRefGain');
      if(refFill)refFill.style.width='0%';if(refGain)refGain.textContent='—';
    }
    const tip=document.getElementById('gainTip');
    if(tip){
      let msg, col='var(--dim)';
      if(!genOn) msg="Play a signal to check the levels.";
      else if(micDb>=-1){ msg="⚠ Clipping! Reduce microphone gain on the mixer."; col='var(--hot)'; }
      else if(micDb>=-8){ msg="Strong - you can lower the mic gain a little."; col='var(--warn)'; }
      else if(micDb>=-40){ msg="✓ A good level - it is possible to measure."; col='#39d98a'; }
      else { msg="Weak — increase the mic gain in the mixer or increase the PA volume."; col='var(--warn)'; }
      tip.textContent=msg; tip.style.color=col;
    }
  }
  if(rtPanel.classList.contains('open')){
    analyser.getFloatTimeDomainData(timeData);
    setGainEl(document.getElementById('rtLvlFill'), document.getElementById('rtLvlGain'), levelDb(timeData,2048));
  }
  updateLevel();
  window.GalMultiInput?.update(frozen,v5WorkspaceMode==='rta'&&!alignOn);
  const W=window.workspaceRailAnimating?cv.width/ctx.getTransform().a:cv.clientWidth,H=window.workspaceRailAnimating?cv.height/ctx.getTransform().d:cv.clientHeight;
  const nyquist=audioCtx.sampleRate/2, bins=floatData.length;
  const logMin=Math.log(ISO[0]), logMax=Math.log(ISO[BANDS-1]);
  const xForFreq=f=>((Math.log(f)-logMin)/(logMax-logMin))*W;

  if(analysisView==='overview'){
    const {dt}=updateSpectrumBands(nyquist);
    if(peakHold&&!frozen&&!((abView==='both'||abView==='delta')&&(abA||abB)))rtaVisualDb.forEach((db,b)=>{const v=norm(db);peaks[b]=v>=peaks[b]?v:Math.max(v,peaks[b]-dt*.15);});
    window.GalOverview?.render(nyquist);
  }else if(mode==='rta'){
    drawRta(W,H,nyquist,bins,xForFreq);
    if(eqRangeWorkspaceOpen()){
      drawRtaEqRange(W,H,xForFreq);
      drawRtaEqCorrection(W,H,xForFreq);
    }
  }
  else drawSpec(W,H,nyquist,bins,xForFreq);

  fbFrameCounter++;
  if(fbOn && !frozen && fbFrameCounter % 4 === 0) detectFeedback(nyquist,bins);
}

function computeComplexTf(){
  if(!analyser || !analyserRef) return null;
  const clock=audioCtx.currentTime;
  if(computeComplexTf.lastContext===audioCtx&&clock-computeComplexTf.lastTime<1/30)return;
  computeComplexTf.lastContext=audioCtx;computeComplexTf.lastTime=clock;
  analyser.getFloatTimeDomainData(timeData);
  if(!timeDataRef || timeDataRef.length!==analyserRef.fftSize) timeDataRef=new Float32Array(analyserRef.fftSize);
  analyserRef.getFloatTimeDomainData(timeDataRef);

  const m = tfSwap ? timeDataRef : timeData;
  const r = tfSwap ? timeData : timeDataRef;

  const N = TF_FFT_N;
  for(let i=0; i<N; i++){
    tfXr[i] = r[i] * tfWin[i];         tfXi[i] = 0;
    tfYr[i] = m[i] * tfWin[i];        tfYi[i] = 0;
  }

  fft(tfXr, tfXi, false);
  fft(tfYr, tfYi, false);

  const halfN = N / 2;
  const alpha = tfSmoothA;

  for(let k=0; k<halfN; k++){
    const rx = tfXr[k], ix = tfXi[k];
    const ry = tfYr[k], iy = tfYi[k];

    const pxx = rx*rx + ix*ix;
    const pyy = ry*ry + iy*iy;
    const rawRe = ry*rx + iy*ix;
    const rawIm = iy*rx - ry*ix;
    const corrected=applyDelayPhaseToCross(rawRe,rawIm,k,N,tfDelaySamples);
    const pxyRe=corrected.re,pxyIm=corrected.im;

    if(tfSweepAcquiring){
      tfPxx[k] += pxx;tfPyy[k] += pyy;tfPxyRe[k] += pxyRe;tfPxyIm[k] += pxyIm;
    }else{
      tfPxx[k] = alpha * tfPxx[k] + (1 - alpha) * pxx;
      tfPyy[k] = alpha * tfPyy[k] + (1 - alpha) * pyy;
      tfPxyRe[k] = alpha * tfPxyRe[k] + (1 - alpha) * pxyRe;
      tfPxyIm[k] = alpha * tfPxyIm[k] + (1 - alpha) * pxyIm;
    }
  }
  computeComplexTf.frame=(computeComplexTf.frame||0)+1;
}

function applyDelayPhaseToCross(re,im,k,n,delaySamples){
  if(!delaySamples)return {re,im};
  const phase=2*Math.PI*k*delaySamples/n,c=Math.cos(phase),s=Math.sin(phase);
  return {re:re*c-im*s,im:re*s+im*c};
}

function drawRtaEqRange(W,H,xForFreq){
  const meterH=(window.innerWidth>=1000)?0:((meterEl&&meterEl.style.display!=='none')?28:6),plotH=H-meterH-6;
  const xLo=xForFreq(eqMinFreq),xHi=xForFreq(eqMaxFreq);
  syncEqRangeDomHandles();
  ctx.save();ctx.setLineDash([]);
  const handle=(x,label,side,color)=>{
    const active=eqRtaRangeDrag===side;
    ctx.globalAlpha=active?1:.72;ctx.strokeStyle=color;ctx.lineWidth=active?2.4:1.35;ctx.setLineDash(active?[]:[4,4]);
    ctx.beginPath();ctx.moveTo(x,(v5WorkspaceMode==='tf'?110:54)+24);ctx.lineTo(x,plotH);ctx.stroke();ctx.setLineDash([]);
    ctx.font="700 10px Arial";
    const bw=Math.max(68,ctx.measureText(label).width+16),bh=20,bx=side==='min'?Math.min(x+5,W-bw-4):Math.max(4,x-bw-5),by=v5WorkspaceMode==='tf'?110:54,r=7;
    ctx.beginPath();ctx.moveTo(bx+r,by);ctx.lineTo(bx+bw-r,by);ctx.quadraticCurveTo(bx+bw,by,bx+bw,by+r);ctx.lineTo(bx+bw,by+bh-r);ctx.quadraticCurveTo(bx+bw,by+bh,bx+bw-r,by+bh);ctx.lineTo(bx+r,by+bh);ctx.quadraticCurveTo(bx,by+bh,bx,by+bh-r);ctx.lineTo(bx,by+r);ctx.quadraticCurveTo(bx,by,bx+r,by);ctx.closePath();
    ctx.fillStyle=sunMode?'rgba(255,255,255,.94)':'rgba(8,19,28,.92)';ctx.fill();ctx.strokeStyle=color;ctx.lineWidth=1;ctx.stroke();
    ctx.fillStyle=sunMode?'#1e293b':'#dce8f0';ctx.textAlign='center';ctx.fillText(label,bx+bw/2,by+13.5);
    ctx.beginPath();ctx.arc(x,by+24,active?4.5:3.2,0,Math.PI*2);ctx.fillStyle=color;ctx.fill();ctx.globalAlpha=1;
  };
  handle(xLo,'HPF · '+fLabel(eqMinFreq)+' Hz','min','#38bdf8');
  handle(xHi,'LPF · '+fLabel(eqMaxFreq)+' Hz','max','#f59e0b');
  ctx.restore();
}

function drawRtaEqCorrection(W,H,xForFreq){
  if(!eqCorrectionVisible||!eqCurveData||!eqCurveData.freqs||!eqCurveData.corr)return;
  const meterH=(window.innerWidth>=1000)?0:((meterEl&&meterEl.style.display!=='none')?28:6),plotH=H-meterH-6;
  const ribbonH=Math.min(82,Math.max(58,plotH*.18)),top=plotH-ribbonH-5,mid=top+ribbonH/2,scale=(ribbonH*.38)/6;
  const pts=[];for(let i=0;i<eqCurveData.freqs.length;i++){const f=eqCurveData.freqs[i],v=eqCurveData.corr[i];if(v!=null&&Number.isFinite(v))pts.push({x:xForFreq(f),y:mid-v*scale,v});}
  if(!pts.length)return;
  ctx.save();ctx.fillStyle=sunMode?'rgba(255,255,255,.88)':'rgba(5,14,21,.82)';ctx.fillRect(0,top,W,ribbonH);
  ctx.strokeStyle=sunMode?'rgba(71,85,105,.35)':'rgba(148,163,184,.35)';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(0,mid);ctx.lineTo(W,mid);ctx.stroke();
  ctx.beginPath();pts.forEach((p,i)=>i?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.strokeStyle='#55b9f3';ctx.lineWidth=2.5;ctx.lineJoin='round';ctx.stroke();
  pts.forEach(p=>{if(Math.abs(p.v)<.5)return;ctx.beginPath();ctx.arc(p.x,p.y,3,0,Math.PI*2);ctx.fillStyle=p.v<0?'#ff5a78':'#00f590';ctx.fill();});
  ctx.font="800 10px Arial";ctx.textAlign='left';ctx.fillStyle=sunMode?'#334155':'#d8e5ee';ctx.fillText("Suggested EQ correction · ±6dB",10,top+14);
  ctx.textAlign='right';ctx.fillStyle='#00f590';ctx.fillText('+6',W-8,top+12);ctx.fillStyle='#ff5a78';ctx.fillText('−6',W-8,top+ribbonH-6);
  ctx.restore();
}

function updateSpectrumBands(nyquist){
  const now=performance.now();
  const firstVisualFrame=!_lastRtaSmoothTime;
  const dt=_lastRtaSmoothTime?Math.max(.001,Math.min(.25,(now-_lastRtaSmoothTime)/1000)):1/30;
  _lastRtaSmoothTime=now;
  const tau=rtaTimeConstant();
  const smoothAlpha=tau>0?Math.exp(-dt/tau):0;
  if(!frozen&&analyserRef&&refChannel>=0)analyserRef.getFloatFrequencyData(floatDataRef);
  let peakBand=-1,peakVal=0;
  for(let b=0;b<BANDS;b++){
    const fc=ISO[b];
    const rawDb=calibratedResponseDb(binOverlapPowerDb(floatData,fc/R,fc*R,nyquist),fc);
    const displayDb=frozen&&Number.isFinite(avgBuf[b])?lastBandDb[b]:smoothBandDb(b,rawDb,smoothAlpha);
    lastBandDb[b]=displayDb;
    let v=norm(displayDb);
    lastV[b]=v;
    if(!frozen||!Number.isFinite(rtaVisualDb[b]))rtaVisualDb[b]=smoothRtaVisualDb(firstVisualFrame?NaN:rtaVisualDb[b],displayDb,dt,fc,rtaResponseMs);
    if(refChannel>=0&&floatDataRef){
      const rawRef=binOverlapPowerDb(floatDataRef,fc/R,fc*R,nyquist);
      const refDb=frozen&&Number.isFinite(refAvgBuf[b])?lastRefBandDb[b]:smoothBandDb(b,rawRef,smoothAlpha,refAvgBuf);
      lastRefBandDb[b]=refDb;lastRefV[b]=norm(refDb);
      if(!frozen||!Number.isFinite(rtaRefVisualDb[b]))rtaRefVisualDb[b]=smoothRtaVisualDb(firstVisualFrame?NaN:rtaRefVisualDb[b],refDb,dt,fc,rtaResponseMs);
    }else{refAvgBuf[b]=NaN;lastRefBandDb[b]=-120;lastRefV[b]=0;rtaRefVisualDb[b]=-120;}
    if(v>peakVal){peakVal=v;peakBand=b;}

  }
  return {dt,peakBand,peakVal};
}

function drawRta(W,H,nyquist,bins,xForFreq){
  ctx.clearRect(0,0,W,H);
  if(sunMode){
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0,0,W,H);
  }
  const {dt,peakBand,peakVal}=updateSpectrumBands(nyquist);
  if(v5WorkspaceMode==='mr'&&window.GalMr){GalMr.render(ctx,W,H,{cursorX});return;}
  const meterH = (window.innerWidth>=1000) ? 0 : ((meterEl && meterEl.style.display!=='none') ? 28 : 6);
  const plotH = H - meterH - 6;
  ctx.strokeStyle=sunMode ? '#cbd5e1' : '#2b3646'; 
  ctx.fillStyle=sunMode ? '#475569' : '#aeb9c7'; 
  ctx.font="11px Arial"; ctx.textAlign='center';
  const lo=ISO[0], hi=ISO[BANDS-1];
  [20,31.5,50,100,200,500,1000,2000,5000,10000,20000].filter(f=>f>=lo&&f<=hi).forEach(f=>{
    const x=xForFreq(f);
    ctx.globalAlpha=.6; ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,plotH);ctx.stroke(); ctx.globalAlpha=1;
  });
  [0.25,0.5,0.75].forEach(p=>{ctx.globalAlpha=.3;ctx.strokeStyle=sunMode?'#cbd5e1':'#2b3646';ctx.beginPath();ctx.moveTo(0,plotH*p);ctx.lineTo(W,plotH*p);ctx.stroke();ctx.globalAlpha=1;});

  const bw=W/BANDS, gap=Math.max(0.5,bw*0.12);
  const tfRequested = (v5WorkspaceMode==='tf' || alignOn) && floatDataRef && analyserRef;
  const tfOpen = tfRequested && tfHasReferenceSignal();
  
  const qBar = document.getElementById('tfQuickBar');
  if(qBar) qBar.classList.toggle('show', tfRequested && !alignOn);

  const studioBars=ctx.createLinearGradient(0,plotH,0,0);
  [['#0875ff',0],['#00c9ee',.28],['#00ecb0',.50],['#62f052',.70],['#ffdc31',.86],['#ff5266',1]].forEach(([color,stop])=>studioBars.addColorStop(stop,color));
  const abCompare = (abView==='both' || abView==='delta') && (abA || abB);

  for(let b=0;b<BANDS;b++){
    if(!tfRequested && !abCompare && !(v5WorkspaceMode==='mr'&&analyserRef)){
      const barV=norm(rtaVisualDb[b]);
      const x=b*bw+gap/2, barW=bw-gap;
      const barH=barV*plotH, y=plotH-barH;
      let col= barV<0.85?'rgba('+accentRgb[0]+','+accentRgb[1]+','+accentRgb[2]+','+(sunMode?.90:.98)+')' : 'var(--hot)';
      ctx.fillStyle=sunMode?col:studioBars; ctx.fillRect(x,y,barW,barH);
      if(peakHold){
        if(!frozen){if(barV>=peaks[b])peaks[b]=barV;else peaks[b]=Math.max(barV,peaks[b]-dt*.15);}
        const py=plotH-peaks[b]*plotH;
        ctx.fillStyle=sunMode?'#0f172a':'rgba(255,255,255,.85)'; ctx.fillRect(x,py-2,barW,2);
      }
    }
  }

  if(!tfRequested&&!abCompare&&v5WorkspaceMode==='rta')window.GalMultiInput?.draw(ctx,plotH,nyquist,xForFreq,ISO,R,norm,binOverlapPowerDb,frozen);
  if(!tfRequested&&!abCompare&&v5WorkspaceMode==='mr'&&analyserRef)drawDualInputRta(W,plotH,nyquist);
  
  if(tfRequested){
    const alignView = alignOn;
    
    if(tfOpen)computeComplexTf();
    // V5.5.3 TF Pro: when TF is selected, the main graph is the transfer
    // magnitude response. Raw MIC/REF curves remain available before TF opens.
    if(!alignView){
      if(tfHasReferenceSignal()||tfWorkingAverage) tfDrawSelectedView(W,plotH,nyquist,xForFreq);
      else tfDrawDualLiveView(W,plotH,nyquist);
    }

    if(tfOpen && showTfCoh && !alignView && tfViewMode==='overlay'){
      ctx.beginPath();
      for(let px = 0; px <= W; px += 2){
        const f = freqForX(px);
        const k = Math.min(TF_FFT_N/2 - 1, Math.round(f / nyquist * (TF_FFT_N/2)));
        const pxx = tfPxx[k], pyy = tfPyy[k];
        const pxySq = tfPxyRe[k]*tfPxyRe[k] + tfPxyIm[k]*tfPxyIm[k];
        const coh = Math.max(0, Math.min(1, pxySq / (pxx * pyy + 1e-12)));
        const y = plotH - coh * plotH;
        px === 0 ? ctx.moveTo(px, y) : ctx.lineTo(px, y);
      }
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.75)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 2]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if(tfOpen && showTfPhase && !alignView && tfViewMode==='overlay'){
      const Np=TF_FFT_N/2, unwrap=!!window.tfPhaseUnwrap, gateOn=window.tfPhaseGateEnabled!==false;
      const cursorHz=Number(window.tfPhaseCursorHz)||1000;
      const cursorK=Math.max(1,Math.min(Np-1,Math.round(cursorHz/nyquist*Np)));
      const cursorPhase=Math.atan2(tfPxyIm[cursorK],tfPxyRe[cursorK]);
      const zeroRef=window.tfPhaseZeroAtCursor?cursorPhase:0;
      ctx.strokeStyle='rgba(34,197,94,0.92)';ctx.lineWidth=1.8;ctx.beginPath();
      let penDown=false,prevRaw=0,cum=0,have=false,prevY=0;
      for(let px=0;px<=W;px+=2){
        const f=freqForX(px),k=Math.min(Np-1,Math.max(1,Math.round(f/nyquist*Np)));
        const pxx=tfPxx[k],pyy=tfPyy[k],pxySq=tfPxyRe[k]*tfPxyRe[k]+tfPxyIm[k]*tfPxyIm[k];
        const coh=Math.max(0,Math.min(1,pxySq/(pxx*pyy+1e-12)));
        if(gateOn&&coh<tfCohGate){penDown=false;have=false;continue;}
        const raw=Math.atan2(tfPxyIm[k],tfPxyRe[k])-zeroRef;
        let phase=raw;
        if(unwrap){
          if(have){let d=raw-prevRaw;while(d>Math.PI)d-=2*Math.PI;while(d<-Math.PI)d+=2*Math.PI;cum+=d}else cum=raw;
          phase=cum;prevRaw=raw;have=true;
          // Auto scale unwrapped phase to a practical ±720° window.
          const deg=Math.max(-720,Math.min(720,phase*180/Math.PI));
          const y=plotH*(1-(deg+720)/1440);
          penDown?ctx.lineTo(px,y):ctx.moveTo(px,y);penDown=true;prevY=y;
        }else{
          let wrapped=phase;while(wrapped>Math.PI)wrapped-=2*Math.PI;while(wrapped<-Math.PI)wrapped+=2*Math.PI;
          const y=plotH*(0.5-wrapped/(2*Math.PI));
          if(penDown&&Math.abs(y-prevY)>plotH*.5)penDown=false;
          penDown?ctx.lineTo(px,y):ctx.moveTo(px,y);penDown=true;prevY=y;
        }
      }
      ctx.stroke();
      // Phase reference grid and frequency cursor.
      ctx.save();ctx.font="9px Arial";ctx.fillStyle=sunMode?'#64748b':'#8291a3';
      const labels=unwrap?[-720,-360,0,360,720]:[-180,-90,0,90,180];
      labels.forEach(d=>{const y=unwrap?plotH*(1-(d+720)/1440):plotH*(.5-d/360);ctx.strokeStyle=d===0?'rgba(34,197,94,.28)':'rgba(148,163,184,.10)';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(W,y);ctx.stroke();ctx.fillText(d+'°',4,Math.max(10,Math.min(plotH-2,y-2)));});
      const cx=xForFreq(cursorHz);ctx.strokeStyle='rgba(255,255,255,.50)';ctx.setLineDash([4,4]);ctx.beginPath();ctx.moveTo(cx,0);ctx.lineTo(cx,plotH);ctx.stroke();ctx.setLineDash([]);
      ctx.restore();
    }

    // ---- Sub / Top crossover alignment: unwrapped phase, marker and phase difference ----
    if(alignView || (showXover && (phaseSub || phaseTop))){
      const N2 = TF_FFT_N/2;
      const toDeg=r=>r*180/Math.PI;
      const wrap=d=>{ while(d>180)d-=360; while(d<-180)d+=360; return d; };
      // Unwrap phase snapshots with coherence gating
      const unwrapSnap=(snap)=>{
        if(!snap) return null;
        const u=new Float32Array(N2); let cum=0, prev=0, have=false;
        for(let k=0;k<N2;k++){
          if(snap.coh[k] < tfCohGate){ u[k]=NaN; have=false; continue; }
          const p=snap.ph[k];
          if(have){ let d=p-prev; while(d>Math.PI)d-=2*Math.PI; while(d<-Math.PI)d+=2*Math.PI; cum+=d; }
          else cum=p;
          u[k]=cum; prev=p; have=true;
        }
        return u;
      };
      const uSub = alignView ? unwrapSnap(phaseSub) : null;
      const uTop = alignView ? unwrapSnap(phaseTop) : null;

      // Automatic Y range for unwrapped alignment phase
      let yMinDeg=-180, yMaxDeg=180;
      if(alignView && (uSub || uTop)){
        let mn=1e9, mx=-1e9;
        [uSub,uTop].forEach(u=>{ if(!u) return; for(let k=0;k<N2;k++){ const v=u[k]; if(!isNaN(v)){ const d=toDeg(v); if(d<mn)mn=d; if(d>mx)mx=d; } } });
        if(mn<mx){ const pad=Math.max(30,(mx-mn)*0.15); yMinDeg=mn-pad; yMaxDeg=mx+pad; }
      }
      // ---- Layout: response (dB) above, phase (degrees) below ----
      const magH = alignView ? plotH*0.5 : 0;
      const phBase = magH + (alignView?8:0);
      const phH = plotH - phBase;
      const degToY = deg => phBase + phH*(1-(deg-yMinDeg)/(yMaxDeg-yMinDeg));

      // Scale magnitude automatically from the Sub / Top response
      let magMin=-60, magMax=0;
      if(alignView){
        let mn=1e9, mx=-1e9;
        [phaseSub,phaseTop].forEach(s=>{ if(!s||!s.mag) return; for(let k=0;k<N2;k++){ if(s.coh[k]>=tfCohGate){ const m=s.mag[k]; if(m<mn)mn=m; if(m>mx)mx=m; } } });
        if(mn<mx){ const pad=Math.max(6,(mx-mn)*0.12); magMin=mn-pad; magMax=mx+pad; }
      }
      const magToY = db => Math.max(0,Math.min(magH, magH*(1-(db-magMin)/(magMax-magMin))));

      if(alignView){
        // Magnitude grid and dB labels
        ctx.strokeStyle=sunMode?'rgba(0,0,0,.10)':'rgba(255,255,255,.08)'; ctx.lineWidth=1;
        ctx.fillStyle=sunMode?'#475569':'#64748b'; ctx.font="10px Arial";
        const mstep=(magMax-magMin)>40?12:6;
        for(let d=Math.ceil(magMin/mstep)*mstep; d<=magMax; d+=mstep){
          const y=magToY(d); if(y<0||y>magH) continue;
          ctx.beginPath(); ctx.moveTo(0,y); ctx.lineTo(W,y); ctx.stroke();
          const pd=ctx.direction; ctx.direction='ltr'; ctx.textAlign='left';
          ctx.fillText(d.toFixed(0)+'dB', 4, y-2);
          ctx.direction=pd; ctx.textAlign='start';
        }
        // Divider between response and phase
        ctx.strokeStyle=sunMode?'rgba(0,0,0,.25)':'rgba(255,255,255,.22)'; ctx.lineWidth=1;
        ctx.beginPath(); ctx.moveTo(0,magH); ctx.lineTo(W,magH); ctx.stroke();
        // Region labels
        ctx.fillStyle=sunMode?'#94a3b8':'#94a3b8'; ctx.font="10px Arial";
        const pd2=ctx.direction; ctx.direction='ltr'; ctx.textAlign='right';
        ctx.fillText("Response", W-6, 12);
        ctx.fillText("Phase", W-6, phBase+12);
        ctx.direction=pd2; ctx.textAlign='start';
        // Phase grid and degree labels
        ctx.strokeStyle=sunMode?'rgba(0,0,0,.12)':'rgba(255,255,255,.10)'; ctx.lineWidth=1;
        ctx.fillStyle=sunMode?'#475569':'#64748b'; ctx.font="10px Arial";
        const step = (yMaxDeg-yMinDeg)>540?180:90;
        for(let d=Math.ceil(yMinDeg/step)*step; d<=yMaxDeg; d+=step){
          const y=degToY(d); if(y<phBase-1||y>plotH+1) continue;
          ctx.globalAlpha = d===0?0.5:1;
          ctx.beginPath(); ctx.moveTo(0,y); ctx.lineTo(W,y); ctx.stroke(); ctx.globalAlpha=1;
          const pd=ctx.direction; ctx.direction='ltr'; ctx.textAlign='left';
          ctx.fillText(d+'°', 4, y-2);
          ctx.direction=pd; ctx.textAlign='start';
        }
      }

      // Magnitude: thin lines in the upper region
      const drawMag=(snap,color)=>{
        if(!alignView || !snap || !snap.mag) return;
        ctx.strokeStyle=color; ctx.lineWidth=1.5; ctx.globalAlpha=0.85; ctx.beginPath();
        let pen=false;
        for(let px=0;px<=W;px+=2){
          const f=freqForX(px), k=Math.min(N2-1, Math.round(f/nyquist*N2));
          if(snap.coh[k] < tfCohGate){ pen=false; continue; }
          const y=magToY(snap.mag[k]);
          pen?ctx.lineTo(px,y):ctx.moveTo(px,y); pen=true;
        }
        ctx.stroke(); ctx.globalAlpha=1;
      };
      drawMag(phaseSub, '#38bdf8');
      drawMag(phaseTop, '#e879f9');

      // Phase: thick lines in the lower region
      const drawSnap=(snap,unw,color)=>{
        if(!snap) return;
        ctx.strokeStyle=color; ctx.lineWidth=2.5; ctx.beginPath();
        let pen=false, prevY=0;
        for(let px=0;px<=W;px+=2){
          const f=freqForX(px);
          const k=Math.min(N2-1, Math.round(f/nyquist*N2));
          if(snap.coh[k] < tfCohGate){ pen=false; continue; }
          let y;
          if(alignView){ const v=unw[k]; if(isNaN(v)){ pen=false; continue; } y=degToY(toDeg(v)); }
          else { y=plotH*Math.max(0,Math.min(1, 0.5 - snap.ph[k]/(2*Math.PI))); }
          if(pen && Math.abs(y-prevY)>phH*0.5) pen=false;
          pen?ctx.lineTo(px,y):ctx.moveTo(px,y);
          pen=true; prevY=y;
        }
        ctx.stroke();
      };
      drawSnap(phaseSub, uSub, '#38bdf8');  // Sub = cyan
      drawSnap(phaseTop, uTop, '#e879f9');  // Top = pink

      // Crossover frequency marker
      const mx=xForFreq(xoverF);
      ctx.strokeStyle='rgba(255,255,255,.55)'; ctx.setLineDash([5,4]); ctx.lineWidth=1;
      ctx.beginPath(); ctx.moveTo(mx,0); ctx.lineTo(mx,plotH); ctx.stroke(); ctx.setLineDash([]);

      const k=Math.min(N2-1, Math.round(xoverF/nyquist*N2));
      const subOk = phaseSub && phaseSub.coh[k]>=tfCohGate;
      const topOk = phaseTop && phaseTop.coh[k]>=tfCohGate;

      const boxW=228;
      const bx=Math.min(W-boxW-8, Math.max(10, mx+8)), by=10;
      ctx.fillStyle=sunMode?'rgba(255,255,255,.92)':'rgba(10,15,25,.85)';
      ctx.fillRect(bx,by,boxW,86);
      ctx.strokeStyle='rgba(148,163,184,.5)'; ctx.lineWidth=1; ctx.strokeRect(bx,by,boxW,86);
      ctx.font="12px Arial";
      const prevDir=ctx.direction; ctx.direction='ltr'; ctx.textAlign='right';
      const rx=bx+boxW-10;
      ctx.fillStyle=sunMode?'#0f172a':'#e5e7eb'; ctx.fillText("Crossover: "+xoverF+' Hz', rx, by+18);
      ctx.fillStyle='#38bdf8'; ctx.fillText("Sub: "+(subOk?toDeg(phaseSub.ph[k]).toFixed(0)+'°':"— Low coherence"), rx, by+36);
      ctx.fillStyle='#e879f9'; ctx.fillText("Top: "+(topOk?toDeg(phaseTop.ph[k]).toFixed(0)+'°':"— Low coherence"), rx, by+54);
      if(subOk && topOk){
        const d=wrap(toDeg(phaseTop.ph[k]-phaseSub.ph[k])); const ad=Math.abs(d);
        const col = ad<30?'#22c55e':'#f59e0b';
        const verdict = ad<30?"Aligned ✓":"Recommendation below";
        ctx.fillStyle=col; ctx.fillText('Δφ: '+(d>0?'+':'')+d.toFixed(0)+'°  '+verdict, rx, by+76);
      } else {
        ctx.fillStyle=sunMode?'#64748b':'#94a3b8'; ctx.fillText("Capture Sub and Top to measure Δφ", rx, by+76);
      }
      ctx.direction=prevDir; ctx.textAlign='start';
    }
    
    ctx.font="11px Arial"; ctx.textAlign='start';
    if((alignView||tfViewMode==='overlay')&&showTfCoh){ ctx.fillStyle='rgba(239, 68, 68, 0.9)'; ctx.fillText('- - COHERENCE', 10, 64); }
    if((alignView||tfViewMode==='overlay')&&showTfPhase){ ctx.fillStyle='rgba(34, 197, 94, 0.9)'; ctx.fillText('— PHASE', 10, showTfCoh?78:64); }
  }
  
  if(refCurve && refCurve.v && refCurve.bands===BANDS){
    ctx.strokeStyle='#b57bff'; ctx.lineWidth=2; ctx.setLineDash([5,4]); ctx.beginPath();
    for(let b=0;b<BANDS;b++){ const x=b*bw+bw/2, yy=plotH-refCurve.v[b]*plotH; b===0?ctx.moveTo(x,yy):ctx.lineTo(x,yy); }
    ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle='#b57bff'; ctx.font="11px Arial"; ctx.textAlign='start';
    ctx.fillText("- - before", 10, tfOpen?(showTfCoh&&showTfPhase?70:showTfCoh||showTfPhase?56:42):14);
  }

  if(!tfOpen){
    tfTraces.filter(t=>t.type==='rta'&&t.visible!==false&&t.bands===BANDS).forEach(t=>{
      ctx.strokeStyle=t.color;ctx.lineWidth=1.7;ctx.globalAlpha=.98;ctx.beginPath();
      t.values.forEach((v,b)=>{const x=b*bw+bw/2,yy=plotH-v*plotH;b===0?ctx.moveTo(x,yy):ctx.lineTo(x,yy);});
      ctx.stroke();ctx.globalAlpha=1;
    });
    if(tfRequested && !alignOn && !tfHasReferenceSignal() && tfWorkingAverage){
      ctx.save();ctx.font="600 10px Arial";ctx.textAlign='right';
      ctx.font="500 10px Arial";
      ctx.fillStyle=sunMode?'#526674':'#94a8b3';
      ctx.fillText('Reference low · check input',W-12,60,W*.42);ctx.restore();
    }
  }

  // ---- A/B comparison (before/after adjustment) ----
  if(abA || abB){
    const graph=(snap,line,fill,doFill)=>{
      if(!snap || !snap.f || !snap.f.length) return;
      if(doFill){
        ctx.beginPath();
        ctx.moveTo(xForFreq(snap.f[0]), plotH);
        for(let i=0;i<snap.f.length;i++){ const x=xForFreq(snap.f[i]), yy=plotH-norm(snap.db[i])*plotH; ctx.lineTo(x,yy); }
        ctx.lineTo(xForFreq(snap.f[snap.f.length-1]), plotH);
        ctx.closePath(); ctx.fillStyle=fill; ctx.fill();
      }
      ctx.beginPath();
      for(let i=0;i<snap.f.length;i++){ const x=xForFreq(snap.f[i]), yy=plotH-norm(snap.db[i])*plotH; i===0?ctx.moveTo(x,yy):ctx.lineTo(x,yy); }
      ctx.strokeStyle=line; ctx.lineWidth=2.5; ctx.lineJoin='round'; ctx.stroke();
    };
    ctx.font="12px Arial"; ctx.textAlign='start';
    let ly = tfOpen ? 92 : 20;
    if(abView!=='off'){
      const bothOn = (abView==='both');
      if((abView==='A'||abView==='both') && abA){ graph(abA,'#f59e0b','rgba(245,158,11,0.18)',bothOn); ctx.fillStyle='#f59e0b'; ctx.fillText("■ Before adjustment (A)",10,ly); ly+=16; }
      if((abView==='B'||abView==='both') && abB){ graph(abB,'#22c55e','rgba(34,197,94,0.18)',bothOn); ctx.fillStyle='#22c55e'; ctx.fillText("■ After adjustment (B)",10,ly); ly+=16; }
      if(abView==='delta' && abA && abB){
        const midY=plotH/2;
        ctx.setLineDash([4,4]); ctx.strokeStyle=sunMode?'rgba(0,0,0,.25)':'rgba(255,255,255,.28)';
        ctx.beginPath(); ctx.moveTo(0,midY); ctx.lineTo(W,midY); ctx.stroke(); ctx.setLineDash([]);
        ctx.strokeStyle='#39d98a'; ctx.lineWidth=2.5; ctx.beginPath();
        const n=Math.min(abA.f.length, abB.f.length);
        for(let i=0;i<n;i++){
          const diff=abB.db[i]-abA.db[i];
          const x=xForFreq(abA.f[i]), yy=midY-(diff*(plotH/40));
          i===0?ctx.moveTo(x,yy):ctx.lineTo(x,yy);
        }
        ctx.stroke();
        ctx.fillStyle='#39d98a'; ctx.fillText("Δ after−before · center line=0 · range ±20dB",10,ly); ly+=16;
      }
    }
    if(abA && !abB){
      ctx.fillStyle=sunMode?'#b45309':'#fbbf24';
      ctx.fillText("Before (A) is captured ✓ — adjust the system and then press \"Capture after (B)\"", 10, ly);
    }
  }
  if(snapCurve && snapCurve.length===BANDS){
    ctx.strokeStyle='#ffb020'; ctx.lineWidth=2; ctx.beginPath();
    for(let b=0;b<BANDS;b++){
      const x=b*bw+bw/2, yy=plotH-snapCurve[b]*plotH;
      b===0?ctx.moveTo(x,yy):ctx.lineTo(x,yy);
    }
    ctx.stroke();
    ctx.fillStyle='#ffb020'; ctx.font="10px Arial"; ctx.textAlign='start';
    ctx.fillText("freeze", 8, 12);
    const peaks=[];
    for(let b=1;b<BANDS-1;b++){
      const v=snapCurve[b];
      if(v>snapCurve[b-1] && v>=snapCurve[b+1] && v>0.35) peaks.push({b,v});
    }
    peaks.sort((a,z)=>z.v-a.v);
    peaks.slice(0,6).forEach(p=>{
      const b=p.b, x=b*bw+bw/2, yy=plotH-p.v*plotH;
      const fc=ISO[b]; let lo=Math.floor((fc/R)/nyquist*bins), hi=Math.ceil((fc*R)/nyquist*bins);
      lo=Math.max(1,lo); hi=Math.min(bins-1,hi); let bMax=-999, bi=lo;
      for(let i=lo;i<=hi;i++){ if(floatData[i]>bMax){bMax=floatData[i];bi=i;} }
      const hz=bi*nyquist/bins;
      const lbl=hz>=1000?(hz/1000).toFixed(2)+'k':Math.round(hz)+'';
      ctx.fillStyle='#ffb020'; ctx.beginPath(); ctx.arc(x,yy,3,0,6.28); ctx.fill();
      ctx.font="10px Arial"; ctx.textAlign='center';
      const tw=ctx.measureText(lbl).width+6;
      ctx.fillStyle=sunMode?'#f1f5f9':'rgba(13,17,23,.9)'; ctx.fillRect(x-tw/2, yy-16, tw, 13);
      ctx.fillStyle='#b45309'; ctx.fillText(lbl, x, yy-6);
    });
  }
  if(dragging && Math.abs(dragX1-dragX0)>4){
    const xa=Math.min(dragX0,dragX1), xb=Math.max(dragX0,dragX1);
    ctx.fillStyle='rgba(47,155,255,.15)'; ctx.fillRect(xa,0,xb-xa,plotH);
    ctx.strokeStyle='rgba(47,155,255,.8)'; ctx.lineWidth=1;
    ctx.strokeRect(xa,0,xb-xa,plotH);
  }
  // Target uses each graph's own vertical scale: normalized level in RTA and
  // relative dB (0 dB centre) in TF.
  if(targetVisible && targetMode!=='off' && !alignOn && !tfRequested){
    ctx.strokeStyle='rgba(80,230,140,.8)'; ctx.setLineDash([6,5]); ctx.lineWidth=2; ctx.beginPath();
    for(let b=0;b<BANDS;b++){
      const x=b*bw+bw/2;
      const yy=tfOpen
        ? tfMagY(targetDb(ISO[b]),plotH)
        : plotH-Math.max(0.05, Math.min(0.95, 0.55 + targetDb(ISO[b])*0.03))*plotH;
      b===0?ctx.moveTo(x,yy):ctx.lineTo(x,yy);
    }
    ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle='rgba(80,230,140,.9)'; ctx.font="10px Arial"; ctx.textAlign='end';
    ctx.fillText(tfOpen?(targetMode==='house'?'Target House · TF':'Target 0dB · TF'):(targetMode==='house'?"Target House":"flat target"), W-8, 12);
  }
  if(!tfRequested && cursorX!=null && cursorX>=0 && cursorX<=W){
    const cf=freqForX(cursorX);
    const bi=Math.max(0,Math.min(BANDS-1,Math.floor(cursorX/bw)));
    ctx.strokeStyle=sunMode?'rgba(0,0,0,.55)':'rgba(255,255,255,.55)'; ctx.setLineDash([3,3]); ctx.lineWidth=1;
    ctx.beginPath();ctx.moveTo(cursorX,0);ctx.lineTo(cursorX,plotH);ctx.stroke(); ctx.setLineDash([]);
    const fl=cf>=1000?(cf/1000).toFixed(2)+'kHz':Math.round(cf)+'Hz';
    let label;
    if(tfOpen&&tfDisplaySnapshot){const s=tfDisplaySnapshot,k=Math.min(s.mag.length-1,Math.max(1,Math.round(cf/s.sr*TF_FFT_N))),rd=s.refDb[k]-s.refOffset,md=s.micDb[k]-s.refOffset,delta=tfNormalizedMagnitude(s,k);label=fl+'  REF '+rd.toFixed(1)+'  MIC '+md.toFixed(1)+'  Δ '+delta.toFixed(1)+' dB';}
    else{const lvl=(lastBandDb[bi]!=null&&lastBandDb[bi]>-119)?('  '+Math.round(lastBandDb[bi])+'dB'):'';label=fl+lvl;}
    ctx.font="12px Arial"; ctx.textAlign='left';
    const tw=ctx.measureText(label).width+12;
    let tx=Math.max(2,Math.min(W-tw-2, cursorX-tw/2));
    ctx.fillStyle=sunMode?'#ffffff':'rgba(13,17,23,.92)'; ctx.fillRect(tx,plotH-42,tw,18);
    ctx.strokeStyle='rgba(47,155,255,.7)'; ctx.strokeRect(tx,plotH-42,tw,18);
    ctx.fillStyle=sunMode?'#0f172a':'#e6ecf3'; ctx.fillText(label,tx+6,plotH-29);
  }
  const visAreas=areas.filter(a=>a.show);
  if(visAreas.length){
    visAreas.forEach(a=>{
      ctx.strokeStyle=a.color; ctx.lineWidth=2; ctx.beginPath(); let started=false;
      for(let k=0;k<GEQ.length;k++){
        const f=GEQ[k]; if(f<ISO[0]||f>ISO[BANDS-1]) continue;
        const x=xForFreq(f), yy=plotH-norm(a.db[k])*plotH;
        started?ctx.lineTo(x,yy):ctx.moveTo(x,yy); started=true;
      }
      ctx.stroke();
    });
    ctx.textAlign='start'; ctx.font="11px Arial";
    visAreas.forEach((a,i)=>{
      const y=30+i*16;
      ctx.fillStyle=a.color; ctx.fillRect(8,y-8,16,3);
      ctx.fillStyle=sunMode?'#0f172a':'#e6ecf3'; ctx.fillText(a.name,28,y-2);
    });
  }
  if(fbOn && fbTrack.size){
    const flagged=[];
    for(const [,rec] of fbTrack){ if(rec.hold>=FB_CONFIRM && rec.swing<FB_MAXSWING) flagged.push(rec); }
    flagged.sort((a,b)=>b.db-a.db);
    ctx.textAlign='center';
    flagged.slice(0,4).forEach(rec=>{
      const x=xForFreq(rec.hz); if(x<0||x>W) return;
      const y=plotH-norm(rec.db)*plotH;
      ctx.fillStyle='rgba(255,59,107,.95)';
      ctx.beginPath(); ctx.arc(x,y-8,4,0,6.283); ctx.fill();
      ctx.strokeStyle='rgba(255,59,107,.9)'; ctx.lineWidth=1;
      ctx.beginPath(); ctx.moveTo(x,y-4); ctx.lineTo(x,y); ctx.stroke();
      const lbl=(rec.hz>=1000?(rec.hz/1000).toFixed(2)+'k':rec.hz+'Hz')+' −'+rec.cut+'dB';
      ctx.font="10px Arial";
      const tw=ctx.measureText(lbl).width+8;
      let tx=Math.max(2,Math.min(W-tw-2, x-tw/2));
      ctx.fillStyle=sunMode?'#fef2f2':'rgba(40,10,18,.92)'; ctx.fillRect(tx,y-26,tw,13);
      ctx.strokeStyle='rgba(255,59,107,.7)'; ctx.strokeRect(tx,y-26,tw,13);
      ctx.fillStyle='#dc2626'; ctx.fillText(lbl, tx+tw/2, y-16);
    });
  }
  // Keep one readable logarithmic frequency scale above the level meter in
  // RTA, M/R and TF. Drawing it last prevents response overlays from hiding it.
  drawSharedFrequencyAxis(W,plotH,xForFreq);
  let exactHz=0;
  if(peakBand>=0 && peakVal>0.05){
    const fc=ISO[peakBand];
    let lo=Math.floor((fc/R)/nyquist*bins), hi=Math.ceil((fc*R)/nyquist*bins);
    lo=Math.max(1,lo); hi=Math.min(bins-1,hi);
    let bMax=-999, bi=lo;
    for(let i=lo;i<=hi;i++){ if(floatData[i]>bMax){ bMax=floatData[i]; bi=i; } }
    let idx=bi;
    if(bi>0&&bi<bins-1){ const a=floatData[bi-1],b=floatData[bi],c=floatData[bi+1], d=a-2*b+c;
      if(d!==0) idx=bi+0.5*(a-c)/d; }
    exactHz=idx*nyquist/bins;
  }
  peakHzEl.textContent = exactHz>0
    ? (exactHz>=1000?(exactHz/1000).toFixed(3)+' kHz':Math.round(exactHz)+' Hz') : '—';
}


// V5.5.3 Waterfall Resonance Finder — integrated into Waterfall.
const wfResonance={enabled:true,frame:0,started:0,tracks:new Map(),candidates:[],maxHz:20000,minPromDb:3,minAgeMs:2400};
window.wfResonance=wfResonance;
function resetWaterfallResonances(){
  if(typeof wfDecayState!=='undefined'){wfDecayState.bands.clear();wfDecayState.lastT=0;}
  wfResonance.frame=0;wfResonance.started=performance.now();wfResonance.tracks.clear();wfResonance.candidates=[];
  if(window.wf3d)window.wf3d.rows=[];
}
window.resetWaterfallResonances=resetWaterfallResonances;
function interpolatedSpectrumHz(data,index,nyquist){
  if(!data?.length)return 0;
  let offset=0;
  if(index>0&&index<data.length-1){
    const a=data[index-1],b=data[index],c=data[index+1],curve=a-2*b+c;
    if(Number.isFinite(curve)&&Math.abs(curve)>1e-7)offset=Math.max(-.5,Math.min(.5,.5*(a-c)/curve));
  }
  return (index+offset)*nyquist/data.length;
}
function preciseSpectrumPeakHz(data,centerHz,nyquist){
  const bins=data?.length||0;if(!bins||!centerHz)return centerHz||0;
  const radius=Math.pow(2,1/12);
  const lo=Math.max(1,Math.floor(centerHz/radius/nyquist*bins));
  const hi=Math.min(bins-2,Math.ceil(centerHz*radius/nyquist*bins));
  let peak=lo;
  for(let i=lo+1;i<=hi;i++)if(data[i]>data[peak])peak=i;
  return interpolatedSpectrumHz(data,peak,nyquist);
}
function spectrumPeakDetail(data,centerHz,nyquist){
  const bins=data?.length||0;if(!bins)return {hz:centerHz||0,prom:0,db:-120};
  const radius=Math.pow(2,1/12),lo=Math.max(2,Math.floor(centerHz/radius/nyquist*bins));
  const hi=Math.min(bins-3,Math.ceil(centerHz*radius/nyquist*bins));
  let peak=lo;for(let i=lo+1;i<=hi;i++)if(data[i]>data[peak])peak=i;
  let sum=0,n=0;
  for(let i=Math.max(1,peak-24);i<=Math.min(bins-2,peak+24);i++){
    if(Math.abs(i-peak)>3&&Number.isFinite(data[i])){sum+=data[i];n++;}
  }
  return {hz:interpolatedSpectrumHz(data,peak,nyquist),prom:data[peak]-(n?sum/n:data[peak]),db:data[peak]};
}
function updateWaterfallResonances(nyquist){
  if(!wfResonance.enabled||frozen||!floatData?.length)return;
  if((++wfResonance.frame)%4)return;
  const now=performance.now();if(!wfResonance.started)wfResonance.started=now;
  const vals=[];
  for(let b=0;b<BANDS;b++){
    const fc=ISO[b];if(fc<20||fc>wfResonance.maxHz){vals[b]=null;continue;}
    vals[b]=calibratedResponseDb(binOverlapPowerDb(floatData,fc/R,fc*R,nyquist),fc);
  }
  for(let b=1;b<BANDS-1;b++){
    const fc=ISO[b],db=vals[b];if(db==null)continue;
    const neigh=[];
    for(let k=Math.max(0,b-3);k<=Math.min(BANDS-1,b+3);k++)if(Math.abs(k-b)>1&&vals[k]!=null)neigh.push(vals[k]);
    if(!neigh.length)continue;
    const local=neigh.reduce((a,v)=>a+v,0)/neigh.length,prom=db-local;
    const detail=spectrumPeakDetail(floatData,fc,nyquist);
    const measuredHz=(prom>=wfResonance.minPromDb*.65||detail.prom>=7)?detail.hz:fc;
    let t=wfResonance.tracks.get(b)||{hz:measuredHz,ema:db,var:0,prom,narrowProm:detail.prom,score:0,hits:0,total:0};
    t.hz+=.38*(measuredHz-t.hz);
    const d=db-t.ema;t.ema+=.16*d;t.var=.86*t.var+.14*d*d;t.prom=.78*t.prom+.22*prom;
    t.narrowProm=.72*(t.narrowProm||0)+.28*detail.prom;t.total++;
    if((t.prom>=wfResonance.minPromDb||t.narrowProm>=7)&&Math.sqrt(Math.max(0,t.var))<3.2){t.hits++;t.score=Math.min(1,t.score+(t.narrowProm>=10?.10:.075));}
    else t.score=Math.max(0,t.score-.045);
    wfResonance.tracks.set(b,t);
  }
  if(now-wfResonance.started<wfResonance.minAgeMs){wfResonance.candidates=[];return;}
  const ranked=[...wfResonance.tracks.values()].filter(t=>t.total>=14&&t.score>=.58&&(t.prom>=wfResonance.minPromDb||t.narrowProm>=7))
    .sort((a,b)=>(b.score*(b.prom+.55*(b.narrowProm||0)))-(a.score*(a.prom+.55*(a.narrowProm||0))));
  const chosen=[];
  for(const t of ranked){if(chosen.some(c=>Math.abs(Math.log2(c.hz/t.hz))<.12))continue;chosen.push(t);if(chosen.length>=3)break;}
  wfResonance.candidates=chosen;
}

// V5.5.3 Waterfall decay validation.
// Adds decay evidence to persistent spectral resonance detection.
const wfDecayState={bands:new Map(),lastT:0};
function updateWaterfallDecayEvidence(nyquist){
  if(!wfResonance||!wfResonance.enabled||!floatData||!ISO?.length)return;
  const now=performance.now();
  wfDecayState.lastT=now;
  const R=Math.pow(2,1/12);
  for(const f of ISO){
    if(f<20||f>Math.min(20000,nyquist*.96)||f>=nyquist)continue;
    const db=calibratedResponseDb(binOverlapPowerDb(floatData,f/R,f*R,nyquist),f);
    if(!Number.isFinite(db))continue;
    let st=wfDecayState.bands.get(f);
    if(!st)st={prev:db,peak:db,fallStart:0,decayDb:0,decayMs:0,events:0,score:0,region:''};
    const drop=st.prev-db;
    if(db>st.peak-1){st.peak=db;st.fallStart=0;st.decayDb=0;st.decayMs=0;}
    if(drop>0.35&&db<st.peak-1.5&&!st.fallStart)st.fallStart=now;
    if(st.fallStart){
      st.decayDb=Math.max(st.decayDb,st.peak-db);st.decayMs=now-st.fallStart;
      if(db>st.prev+.7||st.decayDb>=12||st.decayMs>2200){
        if(st.decayDb>=5&&st.decayMs>=180){
          const slope=st.decayDb/(st.decayMs/1000);
          const region=f<200?'ROOM MODE':f<2000?'RESONANCE':f<8000?'REFLECTION / RING':'HF DECAY';
          const slopeRef=f<200?22:f<2000?34:f<8000?52:72;
          const slopeSpan=f<200?16:f<2000?24:f<8000?34:46;
          const slow=Math.max(0,Math.min(1,(slopeRef-slope)/slopeSpan));
          st.region=region;st.lastSlope=slope;st.score=.65*st.score+.35*slow;st.events++;
        }
        st.peak=db;st.fallStart=0;st.decayDb=0;st.decayMs=0;
      }
    }
    st.prev=db;wfDecayState.bands.set(f,st);
  }
  for(const c of (wfResonance.candidates||[])){
    const cf=c.hz||c.f||0;let best=null,dist=Infinity;
    for(const [f,st] of wfDecayState.bands){const d=Math.abs(Math.log2(f/cf));if(d<dist){dist=d;best=st;}}
    const maxDist=cf<500?.13:cf<4000?.09:.065;
    c.decayEvidence=best&&dist<maxDist?best.score:0;c.decayEvents=best&&dist<maxDist?best.events:0;
    c.decayRegion=best&&dist<maxDist?(best.region||(cf<200?'ROOM MODE':cf<2000?'RESONANCE':cf<8000?'REFLECTION / RING':'HF DECAY')):'';
    c.validated=!!(c.decayEvents>=2&&c.decayEvidence>=.42);
    c.resonanceConfidence=Math.max(0,Math.min(1,.68*(c.score||0)+.32*c.decayEvidence));
  }
}
window.updateWaterfallDecayEvidence=updateWaterfallDecayEvidence;


function waterfallIssueLabel(c){
  const f=c.hz||c.f||0;
  return c.decayRegion||(f<200?'ROOM MODE':f<2000?'RESONANCE':f<8000?'REFLECTION / RING':'HF DECAY');
}
function waterfallConfidence(c){
  const raw=Number.isFinite(c.resonanceConfidence)?c.resonanceConfidence:(c.score||0);
  const evidence=Math.min(1,(c.decayEvents||0)/3);
  return Math.max(0,Math.min(1,raw*(.82+.18*evidence)));
}
function waterfallConfidenceTier(q){return q>=.78?'HIGH':q>=.58?'MEDIUM':'LOW';}
window.waterfallConfidence=waterfallConfidence;

function drawWaterfallResonanceOverlay(W,specH,xForFreq,drawingContext=ctx,options={}){
  const ctx=drawingContext;
  if(!wfResonance.enabled)return;
  ctx.save();
  const visible=wfResonance.candidates.filter(r=>{
    const q=waterfallConfidence(r);
    return r.validated||((r.score||0)>=.72&&((r.prom||0)>=4||(r.narrowProm||0)>=8)&&q>=.62);
  }).slice(0,3);
  visible.forEach((r,i)=>{
    const x=xForFreq(r.hz);if(x<0||x>W)return;
    const g=waterfallGeometry(W,specH,options.toolbarTop),u=(x-g.left)/(g.right-g.left),backX=g.backLeft+u*(g.backRight-g.backLeft),horizon=g.base-g.depth;
    const q=waterfallConfidence(r),hz=Math.round(r.hz)+' Hz';
    ctx.strokeStyle=r.validated?'rgba(60,224,177,.34)':'rgba(245,190,70,.26)';ctx.lineWidth=1;ctx.setLineDash([3,7]);
    ctx.beginPath();ctx.moveTo(backX,horizon);ctx.lineTo(x,g.base);ctx.stroke();ctx.setLineDash([]);
    ctx.beginPath();ctx.arc(backX,horizon-6,3,0,Math.PI*2);ctx.fillStyle=r.validated?'#48dfb4':'#e8bd55';ctx.fill();
    ctx.font="700 9px Arial";ctx.textAlign='center';ctx.fillStyle=r.validated?'#8be8cd':'#d7bd78';
    ctx.fillText(hz+' · '+Math.round(q*100)+'%',backX,Math.max(g.top+12,horizon-16));
  });
  ctx.restore();
  const metric=document.getElementById('uiCtxMetric');
  if(metric&&mode==='spec')metric.textContent=visible.length
    ?'Resonance · '+visible.slice(0,2).map(r=>Math.round(r.hz)+'Hz').join(' · ')
    :(performance.now()-wfResonance.started<wfResonance.minAgeMs?'Analyzing resonances…':'No persistent resonance');
}

function drawWaterfallFrequencyCursor(W,H,nyquist,drawingContext=ctx,options={}){
  const ctx=drawingContext,cursor=options.cursorX!==undefined?options.cursorX:cursorX;
  if(cursor==null)return;
  const {left,right,top,base,depth,backLeft,backRight}=waterfallGeometry(W,H,options.toolbarTop),x=Math.max(left,Math.min(right,cursor));
  const maxHz=Math.min(20000,nyquist*.96),u=(x-left)/Math.max(1,right-left);
  const hz=20*Math.pow(maxHz/20,u);
  const label=hz<1000?hz.toFixed(1)+' Hz':(hz/1000).toFixed(3)+' kHz';
  ctx.save();ctx.direction='ltr';ctx.setLineDash([4,5]);ctx.lineWidth=1;
  ctx.strokeStyle=sunMode?'rgba(2,132,199,.72)':'rgba(103,232,249,.72)';
  const backX=backLeft+u*(backRight-backLeft),horizon=base-depth;
  ctx.beginPath();ctx.moveTo(backX,horizon);ctx.lineTo(x,base);ctx.stroke();ctx.setLineDash([]);
  ctx.font="700 11px Arial";
  const pad=7,tw=ctx.measureText(label).width+pad*2,tx=Math.max(3,Math.min(W-tw-3,backX-tw/2)),ty=Math.max(top+3,horizon-46);
  ctx.fillStyle=sunMode?'rgba(241,245,249,.94)':'rgba(6,21,28,.94)';ctx.strokeStyle=sunMode?'rgba(2,132,199,.7)':'rgba(34,211,238,.72)';
  ctx.lineWidth=1;ctx.beginPath();ctx.roundRect(tx,ty,tw,25,6);ctx.fill();ctx.stroke();
  ctx.fillStyle=sunMode?'#075985':'#a5f3fc';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(label,tx+tw/2,ty+12.5);
  ctx.restore();
}


function wf3dColor(t,alpha=1,shade=1){
  t=Math.max(0,Math.min(1,t));
  const stops=[[0,96,48,255],[.18,0,112,255],[.38,0,240,255],[.58,32,255,80],[.76,255,240,0],[.90,255,96,0],[1,255,32,112]];
  let a=stops[0],b=stops[stops.length-1];
  for(let i=1;i<stops.length;i++){if(t<=stops[i][0]){a=stops[i-1];b=stops[i];break;}}
  const u=(t-a[0])/Math.max(.0001,b[0]-a[0]);
  return `rgba(${Math.round((a[1]+(b[1]-a[1])*u)*shade)},${Math.round((a[2]+(b[2]-a[2])*u)*shade)},${Math.round((a[3]+(b[3]-a[3])*u)*shade)},${alpha})`;
}
function captureWaterfall3dRow(nyquist){
  const now=performance.now();
  if(now-wf3d.lastCapture<wf3d.intervalMs)return;
  wf3d.lastCapture=now;
  const N=240,raw=[];
  const f0=20,f1=Math.min(wf3d.maxHz,nyquist*.96);
  for(let i=0;i<N;i++){
    const u=i/(N-1),fc=f0*Math.pow(f1/f0,u),ratio=Math.pow(2,1/48);
    const db=calibratedResponseDb(binOverlapPowerDb(floatData,fc/ratio,fc*ratio,nyquist),fc);
    raw.push(Math.max(0,Math.min(1,(db-floorDb)/Math.max(20,ceilDb-floorDb))));
  }
  // A short symmetric display filter removes pixel-scale FFT chatter while preserving real peaks.
  const row=raw.map((v,i)=>(raw[Math.max(0,i-2)]+2*raw[Math.max(0,i-1)]+3*v+2*raw[Math.min(N-1,i+1)]+raw[Math.min(N-1,i+2)])/9);
  wf3d.rows.unshift(row);if(wf3d.rows.length>wf3d.maxRows)wf3d.rows.length=wf3d.maxRows;
}
function waterfallGeometry(W,H,toolbarTop=waterfallGeometry.toolbarTop||16){
  const top=Math.min(H*.3,toolbarTop),bottom=Math.max(top+1,H-24),span=bottom-top,left=38,right=Math.max(left+1,W-50);
  return {top,bottom,span,left,right,base:bottom,depth:span*.72,amp:span*.20,backLeft:left+58,backRight:right-88};
}
function drawWaterfall3d(W,H,nyquist,xForFreq,drawingContext=ctx,options={}){
  const ctx=drawingContext;
  if(options.capture!==false&&!frozen)captureWaterfall3dRow(nyquist);
  const rows=wf3d.rows;
  const {top,span,depth,amp,left,right,base,backLeft,backRight}=waterfallGeometry(W,H,options.toolbarTop);
  const timeSpan=Math.max(.1,(Math.max(1,wf3d.maxRows-1)*wf3d.intervalMs)/1000);
  ctx.fillStyle=sunMode?'#f8fafc':'#071015';ctx.fillRect(0,0,W,H);
  // Perspective floor: frequency runs left-to-right, time recedes toward the horizon.
  ctx.save();ctx.direction='ltr';ctx.lineWidth=1;
  for(let j=0;j<=4;j++){
    const p=j/4,y=base-p*depth,x0=left+(backLeft-left)*p,x1=right+(backRight-right)*p;
    ctx.strokeStyle=sunMode?'rgba(15,23,42,.12)':'rgba(112,180,205,.15)';
    ctx.beginPath();ctx.moveTo(x0,y);ctx.lineTo(x1,y);ctx.stroke();
  }
  [20,50,100,200,500,1000,2000,5000,10000,20000].forEach(f=>{
    if(f>Math.min(20000,nyquist*.96))return;
    const u=Math.log(f/20)/Math.log(Math.min(20000,nyquist*.96)/20),x=left+u*(right-left),xb=backLeft+u*(backRight-backLeft);
    ctx.strokeStyle=sunMode?'rgba(15,23,42,.08)':'rgba(112,180,205,.08)';
    ctx.beginPath();ctx.moveTo(x,base);ctx.lineTo(xb,base-depth);ctx.stroke();
  });
  // Draw each measured slice once. This keeps the ridges crisp and avoids synthetic in-between frames.
  for(let rr=rows.length-1;rr>=0;rr--){
    const rowA=rows[rr];
    const age=rr/Math.max(1,wf3d.maxRows-1);if(age>1)continue;
    const z=age*depth;
    const x0=left+(backLeft-left)*age,x1=right+(backRight-right)*age,baseline=base-z;
    const ridgeAmp=Math.min(amp*(1-age*.38),baseline-top-4);
    let rowMin=1,rowMax=0;
    for(let i=0;i<rowA.length;i++){
      const v=rowA[i];if(v<rowMin)rowMin=v;if(v>rowMax)rowMax=v;
    }
    // One measured ridge and one stroke: predictable work and clean line separation.
    const contrast=Math.max(0,Math.min(1,(rowMax-rowMin)/.32));
    const alpha=Math.max(.88,1-age*.12)*(.98+.02*contrast),ridgeGradient=ctx.createLinearGradient(x0,0,x1,0);
    ridgeGradient.addColorStop(0,wf3dColor(1,alpha));ridgeGradient.addColorStop(.28,wf3dColor(.72,alpha));
    ridgeGradient.addColorStop(.52,wf3dColor(.48,alpha));ridgeGradient.addColorStop(.75,wf3dColor(.25,alpha));ridgeGradient.addColorStop(1,wf3dColor(0,alpha));
    // Join adjacent measurements into a translucent 3D surface; the ridge stays as a crisp outline above it.
    if(rr<rows.length-1){
      const rowB=rows[rr+1],ageB=(rr+1)/Math.max(1,wf3d.maxRows-1),zB=ageB*depth;
      const bx0=left+(backLeft-left)*ageB,bx1=right+(backRight-right)*ageB,baseB=base-zB;
      const ampB=Math.min(amp*(1-ageB*.38),baseB-top-4);
      const fillGradient=ctx.createLinearGradient(x0,0,x1,0),fillAlpha=sunMode?.18:.30;
      fillGradient.addColorStop(0,wf3dColor(1,fillAlpha));fillGradient.addColorStop(.28,wf3dColor(.72,fillAlpha));
      fillGradient.addColorStop(.52,wf3dColor(.48,fillAlpha));fillGradient.addColorStop(.75,wf3dColor(.25,fillAlpha));fillGradient.addColorStop(1,wf3dColor(0,fillAlpha));
      ctx.beginPath();
      for(let i=0;i<rowA.length;i++){const x=x0+i/(rowA.length-1)*(x1-x0),y=baseline-rowA[i]*ridgeAmp;if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);}
      for(let i=rowB.length-1;i>=0;i--){const x=bx0+i/(rowB.length-1)*(bx1-bx0),y=baseB-rowB[i]*ampB;ctx.lineTo(x,y);}
      ctx.closePath();ctx.fillStyle=fillGradient;ctx.fill();
    }
    ctx.strokeStyle=ridgeGradient;ctx.lineWidth=rr===0?2:1.05;ctx.beginPath();
    for(let i=0;i<rowA.length;i++){
      const v=rowA[i],x=x0+i/(rowA.length-1)*(x1-x0),y=baseline-v*ridgeAmp;
      if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);
    }
    ctx.stroke();
  }
  // Current spectrum gets the original soft filled foreground silhouette.
  if(rows[0]){
    const row=rows[0];ctx.beginPath();ctx.moveTo(left,base);
    for(let i=0;i<row.length;i++){const x=left+i/(row.length-1)*(right-left),y=base-row[i]*amp;ctx.lineTo(x,y);}
    ctx.lineTo(right,base);ctx.closePath();
    const g=ctx.createLinearGradient(0,base-amp,0,base);
    g.addColorStop(0,'rgba(255,32,112,.19)');g.addColorStop(.28,'rgba(255,240,0,.16)');g.addColorStop(.56,'rgba(32,255,80,.13)');g.addColorStop(1,'rgba(96,48,255,.09)');
    ctx.fillStyle=g;ctx.fill();
  }
  ctx.fillStyle=sunMode?'#334155':'#aebbc6';ctx.font="10px Arial";ctx.textAlign='center';
  [20,50,100,200,500,1000,2000,5000,10000,20000].forEach(f=>{
    if(f>Math.min(20000,nyquist*.96))return;
    const u=Math.log(f/20)/Math.log(Math.min(20000,nyquist*.96)/20),x=left+u*(right-left);
    ctx.fillText(f>=1000?(f/1000)+'k':f,x,H-9);
  });
  // Level scale inside the plot, matching the compact reference instrument style.
  ctx.textAlign='left';ctx.fillStyle=sunMode?'#475569':'#93a3ad';ctx.fillText('dBFS',7,13);
  for(let j=0;j<=4;j++){
    const p=j/4,y=base-p*amp,label=Math.round(floorDb+(ceilDb-floorDb)*p);
    ctx.fillStyle=sunMode?'rgba(71,85,105,.72)':'rgba(147,163,173,.78)';ctx.fillText(String(label),7,Math.max(24,y+3));
  }
  // A real time/depth axis, derived from the selected Waterfall speed.
  ctx.textAlign='left';ctx.fillStyle=sunMode?'#64748b':'#8795a1';
  for(let j=0;j<=4;j++){
    const p=j/4,y=base-p*depth,x=right+(backRight-right)*p+7;
    const sec=p*timeSpan;ctx.fillText(j===0?'0 s':sec.toFixed(sec<1?2:1)+' s',x,y+3);
  }
  ctx.textAlign='right';ctx.fillStyle=sunMode?'#64748b':'#71808d';
  ctx.fillText('TIME / DECAY',W-7,Math.max(13,base-depth-9));
  ctx.restore();
}

function drawSpec(W,H,nyquist,bins,xForFreq){
  updateWaterfallResonances(nyquist);
  const meterH = (window.innerWidth>=1000) ? 0 : ((meterEl && meterEl.style.display!=='none') ? 28 : 6);
  const specH = H - meterH;
  ctx.clearRect(0,0,W,H);
  drawWaterfall3d(W,specH,nyquist,xForFreq);
  let pk=-Infinity,pkf=0;
  let peakBin=1;
  for(let i=1;i<bins-1;i++){ if(floatData[i]>pk){pk=floatData[i];peakBin=i;} }
  pkf=interpolatedSpectrumHz(floatData,peakBin,nyquist);
  peakHzEl.textContent= pk>floorDb ? (pkf>=1000?(pkf/1000).toFixed(1)+' kHz':Math.round(pkf)+' Hz') : '—';  updateWaterfallDecayEvidence(nyquist);
    const wfAxis=waterfallGeometry(W,specH),wfMaxHz=Math.min(20000,nyquist*.96);
    drawWaterfallResonanceOverlay(W,specH,f=>wfAxis.left+Math.log(f/20)/Math.log(wfMaxHz/20)*(wfAxis.right-wfAxis.left));
    drawWaterfallFrequencyCursor(W,specH,nyquist);
}

const FB_MINDB=-50;
const FB_MINQ=6;
const FB_CONFIRM=18;
const FB_MAXSWING=2.5;
function detectFeedback(nyquist,bins){
  const PROM=fbProm;
  const win=24;
  const seen=new Set();
  const iLo=Math.max(2,Math.floor(120/nyquist*bins));
  const iHi=Math.min(bins-2,Math.floor(10000/nyquist*bins));
  for(let i=iLo;i<=iHi;i++){
    const d=floatData[i];
    if(d<FB_MINDB) continue;
    if(!(d>floatData[i-1]&&d>=floatData[i+1])) continue;
    let sum=0,n=0;
    for(let j=i-win;j<=i+win;j++){ if(Math.abs(j-i)>2&&j>=0&&j<bins){sum+=floatData[j];n++;} }
    const avg=sum/Math.max(1,n);
    const prom=d-avg;
    if(prom<PROM) continue;
    let li=i, ri=i;
    while(li>1 && floatData[li]>d-3) li--;
    while(ri<bins-1 && floatData[ri]>d-3) ri++;
    const bw3=Math.max(1,(ri-li))*nyquist/bins;
    const hz=Math.round(i*nyquist/bins);
    const q=Math.max(2,Math.min(30, hz/bw3));
    if(q<FB_MINQ) continue;
    const cut=Math.max(3,Math.min(12, Math.round(prom*0.7)));
    const key=Math.round(hz/ (hz<300?4:hz<2000?10:40));
    seen.add(key);
    const tol = hz<300?5:hz<2000?14:50;
    const rec=fbTrack.get(key);
    if(rec){
      if(Math.abs(hz-rec.hz)<=tol) rec.hold=Math.min(FB_CONFIRM+30, rec.hold+1);
      else rec.hold=Math.max(0, rec.hold-3);
      rec.swing = rec.swing*0.8 + Math.abs(d-rec.db)*0.2;
      rec.db=d; rec.hz=hz; rec.cut=cut; rec.q=q;
    } else {
      fbTrack.set(key,{hold:1, swing:0, db:d, hz:hz, cut:cut, q:q});
    }
  }
  for(const [k,rec] of fbTrack){ if(!seen.has(k)){ rec.hold-=3; if(rec.hold<=0) fbTrack.delete(k);} }
}

loadCalStore();
document.getElementById('ver').textContent='v179';

let accentRgb=[0,184,255];
function applyAccent(hex){
  document.documentElement.style.setProperty('--accent',hex);
  document.documentElement.style.setProperty('--amber',hex);
  const m=/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if(m) accentRgb=[parseInt(m[1],16),parseInt(m[2],16),parseInt(m[3],16)];
  try{ localStorage.setItem('rta_accent',hex); }catch(_){}
}
function lsGet(k){ try{ return localStorage.getItem(k); }catch(_){ return null; } }
function prefSet(k,v){ try{ localStorage.setItem(k, v); }catch(_){} }

safeOn('refCurveBtn', 'click',function(){
  if(refCurve){ refCurve=null; this.classList.remove('on'); this.textContent="Save Before"; return; }
  if(!running || !lastV.length){ alert("Start the microphone and play a signal before saving a reference curve."); return; }
  refCurve={ v:lastV.slice(), bands:BANDS };
  this.classList.add('on'); this.textContent="Clear Before";
});

// ---- A/B: Before/after adjustment ----
function abSnapshot(){ return { f: ISO.slice(), db: lastBandDb.slice() }; }
function syncAbSeg(){ document.querySelectorAll('#abViewSeg button').forEach(x=>x.classList.toggle('on', x.dataset.v===abView)); }
function abHasData(){ return lastBandDb.length && lastBandDb.some(v=>v>-119); }
safeOn('abCapA','click',function(){
  if(!abHasData()){ alert("No measurement to capture yet.\nTurn on the microphone, play a signal (eg pink noise), then press again."); return; }
  abA=abSnapshot(); this.classList.add('on'); this.textContent="✓ Before (A)";
  abView = abB ? 'both' : 'A'; syncAbSeg();
});
safeOn('abCapB','click',function(){
  if(!abHasData()){ alert("No measurement to capture yet.\nTurn on the microphone, play a signal, then press again."); return; }
  abB=abSnapshot(); this.classList.add('on'); this.textContent="✓ After (B)";
  abView = abA ? 'both' : 'B'; syncAbSeg();
});
safeOn('abClear','click',function(){
  abA=null; abB=null; abView='off';
  const a=document.getElementById('abCapA'); if(a){ a.classList.remove('on'); a.textContent="Capture Before (A)"; }
  const b=document.getElementById('abCapB'); if(b){ b.classList.remove('on'); b.textContent="Capture After (B)"; }
  syncAbSeg();
});
document.querySelectorAll('#abViewSeg button').forEach(b=>b.addEventListener('click',function(){ abView=this.dataset.v; syncAbSeg(); }));
safeOn('tfSmooth','input',function(e){
  tfSmoothA = Math.max(0.70, Math.min(0.98, parseInt(e.target.value,10)/100));
  const t = document.getElementById('tfSmoothVal');
  if(t) t.textContent = tfSmoothA>=0.955?"Maximum":tfSmoothA>=0.90?"High":tfSmoothA>=0.85?"Medium":"Fast";
});
safeOn('tfCohGate','input',function(e){
  tfCohGate = Math.max(0, Math.min(0.9, parseInt(e.target.value,10)/100));
  const t = document.getElementById('tfCohGateVal');
  if(t) t.textContent = tfCohGate.toFixed(2);
  if(tfDelayReady){
    tfWorkflowVerified=false;
    syncTfWorkflowUi("<b>The coherence threshold has changed:</b> Do step 2 again",'warn');
  }
});

// ---- Sub / Top crossover alignment ----

safeOn('alignProVerify','click',function(){
  if(!alignRecommendation||!alignRecommendation.reliable){v3Toast("First complete the sub and top measurement");return;}
  const changed=alignRecommendation.delayTarget;
  if(changed==='sub'){phaseSub=null;v3Toast("Measure the subwoofer again after changing the delay");}
  else if(changed==='top'){phaseTop=null;v3Toast("Measure the top again after changing the delay");}
  else {phaseSub=null;phaseTop=null;v3Toast("Measure sub and top again to verify");}
  alignRecommendation=null;showXover=true;updateAlignmentRecommendation();syncPhaseButtons();
});


const alignmentResultHistory=[];
function alignmentReliabilityFromResult(r){
  if(!r)return {score:0,label:'LOW',repeatability:0,reason:'No alignment result'};
  const now=Date.now();
  if(Number.isFinite(r.delayMs)&&Number.isFinite(r.confidence))alignmentResultHistory.push({t:now,delay:r.delayMs,polarity:r.polarity,confidence:r.confidence,coverage:r.coverage||0,coh:r.meanCoherence||0});
  while(alignmentResultHistory.length>6||alignmentResultHistory[0]?.t<now-120000)alignmentResultHistory.shift();
  let repeatability=.45;
  if(alignmentResultHistory.length>=3){
    const a=alignmentResultHistory.slice(-5),av=a.reduce((v,x)=>v+x.delay,0)/a.length;
    const sd=Math.sqrt(a.reduce((v,x)=>v+(x.delay-av)**2,0)/a.length);
    const pol=Math.max(...['normal','inverted'].map(p=>a.filter(x=>x.polarity===p).length))/a.length;
    repeatability=Math.max(0,Math.min(1,(1-Math.min(1,sd/.35))*.7+pol*.3));
  }
  const score=Math.max(0,Math.min(1,.34*(r.confidence||0)+.26*(r.coverage||0)+.22*(r.meanCoherence||0)+.18*repeatability));
  const label=score>=.72&&(r.coverage||0)>=.42&&(r.meanCoherence||0)>=.58&&repeatability>=.62?'HIGH':score>=.52&&(r.coverage||0)>=.30?'MEDIUM':'LOW';
  const reason=label==='HIGH'?'Repeatable alignment':(r.meanCoherence||0)<.5?'Low coherence':(r.coverage||0)<.30?'Low crossover coverage':repeatability<.55?'Repeatability not confirmed':'Weak alignment evidence';
  return {score,label,repeatability,reason,samples:alignmentResultHistory.length};
}
window.alignmentReliabilityFromResult=alignmentReliabilityFromResult;

function optimizeSubTopAlignment(sub,top,sr,crossoverHz,coherenceGate,options){
  options=options||{};
  if(!sub||!top||!sub.ph||!top.ph||!sub.mag||!top.mag||!sub.coh||!top.coh)return {reliable:false,reason:"Sub or top measurements are missing"};
  sr=Math.max(8000,Number(sr)||48000);
  crossoverHz=Math.max(20,Math.min(sr/3,Number(crossoverHz)||90));
  coherenceGate=Math.max(0,Math.min(.95,Number(coherenceGate)||.4));
  const n=Math.min(sub.ph.length,top.ph.length,sub.mag.length,top.mag.length,sub.coh.length,top.coh.length);
  const fftN=Math.max(2,Number(sub.fftN)||Number(top.fftN)||n*2);
  const ratio=Math.pow(2,1/3),fLo=crossoverHz/ratio,fHi=crossoverHz*ratio;
  const points=[];let bandBins=0,cohSum=0,balanceSum=0;
  for(let k=1;k<n;k++){
    const f=k*sr/fftN;if(f<fLo||f>fHi)continue;bandBins++;
    const cs=Number(sub.coh[k]),ct=Number(top.coh[k]),ms=Number(sub.mag[k]),mt=Number(top.mag[k]);
    if(!Number.isFinite(cs)||!Number.isFinite(ct)||cs<coherenceGate||ct<coherenceGate||!Number.isFinite(ms)||!Number.isFinite(mt))continue;
    const a=Math.pow(10,ms/20),b=Math.pow(10,mt/20);if(!(a>0)||!(b>0))continue;
    const balance=Math.min(a,b)/Math.max(a,b);
    if(balance<.08)continue;
    const coh=Math.sqrt(Math.max(0,cs*ct)),weight=coh*Math.sqrt(balance);
    points.push({f,a,b,ps:Number(sub.ph[k]),pt:Number(top.ph[k]),weight,coh,balance});
    cohSum+=coh;balanceSum+=balance;
  }
  const coverage=bandBins?points.length/bandBins:0;
  const meanCoh=points.length?cohSum/points.length:0,meanBalance=points.length?balanceSum/points.length:0;
  const minPoints=Math.max(3,Math.min(5,Math.ceil(bandBins*.5)));
  if(points.length<minPoints)return {reliable:false,reason:"Insufficient reliable points around the crossover",points:points.length,coverage,meanCoh,meanBalance,band:{lo:fLo,hi:fHi}};
  const score=(tauMs,polarity)=>{
    let sum=0,weights=0;
    for(const p of points){
      const relative=p.pt-p.ps-2*Math.PI*p.f*tauMs/1000+(polarity<0?Math.PI:0);
      const combined=Math.sqrt(Math.max(1e-24,p.a*p.a+p.b*p.b+2*p.a*p.b*Math.cos(relative)));
      const efficiency=20*Math.log10(Math.max(1e-12,combined/(p.a+p.b)));
      sum+=p.weight*efficiency;weights+=p.weight;
    }
    return weights?sum/weights:-120;
  };
  const maxDelayMs=Math.max(.5,Math.min(20,Number(options.maxDelayMs)||20));
  const stepMs=Math.max(.01,Math.min(.1,Number(options.stepMs)||.02));
  const steps=Math.ceil(maxDelayMs/stepMs);
  let peakScore=-Infinity;
  for(const polarity of [1,-1])for(let i=-steps;i<=steps;i++)peakScore=Math.max(peakScore,score(i*stepMs,polarity));
  // Several delays one cycle apart can look similar. Among candidates within
  // 0.002dB of the optimum, prefer the smallest physical change and normal
  // polarity, so the recommendation cannot jump to an unnecessary full cycle.
  let chosen=null;
  for(const polarity of [1,-1])for(let i=-steps;i<=steps;i++){
    const tauMs=i*stepMs,s=score(tauMs,polarity);if(s<peakScore-.002)continue;
    const rank=Math.abs(tauMs)+(polarity<0?.005:0);
    if(!chosen||rank<chosen.rank||(rank===chosen.rank&&s>chosen.score))chosen={tauMs,polarity,score:s,rank};
  }
  const baselineScore=score(0,1),improvement=Math.max(0,chosen.score-baselineScore);
  const nearest=points.reduce((best,p)=>Math.abs(p.f-crossoverHz)<Math.abs(best.f-crossoverHz)?p:best,points[0]);
  const wrapDeg=rad=>{let d=rad*180/Math.PI;while(d>180)d-=360;while(d<-180)d+=360;return d;};
  const beforeDeg=wrapDeg(nearest.pt-nearest.ps);
  const afterDeg=wrapDeg(nearest.pt-nearest.ps-2*Math.PI*nearest.f*chosen.tauMs/1000+(chosen.polarity<0?Math.PI:0));
  const balanceConfidence=Math.min(1,meanBalance/.5);
  const confidence=Math.max(0,Math.min(1,meanCoh*(.45+.55*Math.min(1,coverage))*balanceConfidence));
  const reliable=coverage>=.32&&meanCoh>=coherenceGate&&confidence>=.42;
  const noChange=chosen.polarity>0&&Math.abs(chosen.tauMs)<.08&&(improvement<.3||Math.abs(afterDeg)<30);
  return {
    reliable,reason:reliable?'':"Insufficient coherence or level balance around the crossover",
    delayTarget:chosen.tauMs>.04?'top':chosen.tauMs<-.04?'sub':null,
    delayMs:Math.abs(chosen.tauMs),polarityInverted:chosen.polarity<0,noChange,
    improvementDb:improvement,currentScore:baselineScore,optimizedScore:chosen.score,
    beforeDeg,afterDeg,confidence,coverage,meanCoh,meanBalance,points:points.length,
    band:{lo:fLo,hi:fHi},crossoverHz
  };
}

function scheduleAlignBarResize(){
  setTimeout(()=>{
    const bar=document.getElementById('alignBar'),stage=document.getElementById('stage');
    if(!alignOn||!bar||!stage)return;
    stage.style.setProperty('--bar-h',bar.offsetHeight+'px');
    if(typeof resize==='function')resize();
  },0);
}
function updateAlignmentRecommendation(){
  const el=document.getElementById('phRecommendation');if(!el)return;
  el.classList.remove('ready','warn');
  if(!phaseSub||!phaseTop){
    alignRecommendation=null;
    document.getElementById('alignProResult')?.classList.remove('show');
    document.getElementById('alignProApply')?.classList.remove('show');
    if(!tfDelayReady) el.innerHTML="<strong>Step 1:</strong><span>Keep only the top speaker active, then sync TF</span>";
    else if(!phaseSub) el.innerHTML="<strong>Step 2:</strong><span>Mute the top, click Measure Sub and choose Crossover sweep or a continuous broadband source</span>";
    else el.innerHTML="<strong>Step 3:</strong><span>Mute the sub, click Measure Top and choose the same signal source</span>";
    scheduleAlignBarResize();
    return;
  }
  const sr=(phaseSub.sr||phaseTop.sr||(audioCtx&&audioCtx.sampleRate)||48000);
  const rec=optimizeSubTopAlignment(phaseSub,phaseTop,sr,xoverF,tfCohGate,{maxDelayMs:20,stepMs:.02});
  alignRecommendation=rec;
  // Alignment Pro summary cards: never apply DSP automatically; present the
  // measured recommendation and require a re-measure after the engineer changes the system.
  const pro=document.getElementById('alignProResult'),apply=document.getElementById('alignProApply');
  if(pro)pro.classList.toggle('show',!!rec.reliable);
  if(apply)apply.classList.toggle('show',!!rec.reliable);
  if(rec.reliable){
    const target=document.getElementById('alignProTarget'),delay=document.getElementById('alignProDelay'),phase=document.getElementById('alignProPhase'),conf=document.getElementById('alignProConfidence');
    const action=document.getElementById('alignProAction'),meta=document.getElementById('alignProMeta');
    if(target)target.textContent=rec.noChange?'NONE':(rec.delayTarget==='sub'?'SUB':rec.delayTarget==='top'?'TOP':'NONE');
    if(delay)delay.textContent=rec.noChange?'0.00 ms':rec.delayMs.toFixed(2)+' ms';
    if(phase)phase.textContent=(rec.beforeDeg>0?'+':'')+rec.beforeDeg.toFixed(0)+'° → '+(rec.afterDeg>0?'+':'')+rec.afterDeg.toFixed(0)+'°';
    if(conf){conf.textContent=Math.round(rec.confidence*100)+'%';conf.parentElement?.classList.toggle('good',rec.confidence>=.7);conf.parentElement?.classList.toggle('warn',rec.confidence<.7);}
    if(action){
      if(rec.noChange)action.textContent="✓ No change is necessary";
      else action.textContent=(rec.polarityInverted?"Invert sub polarity · ":'')+(rec.delayTarget?"Add "+rec.delayMs.toFixed(2)+" ms to"+(rec.delayTarget==='sub'?"Sub":"Top"):"No delay change");
    }
    if(meta)meta.textContent='Expected improvement '+(rec.improvementDb>12?'>12':rec.improvementDb.toFixed(1))+' dB · '+Math.round(rec.band.lo)+'–'+Math.round(rec.band.hi)+' Hz';
  }
  const range=Math.round(rec.band.lo)+'–'+Math.round(rec.band.hi)+'Hz';
  if(!rec.reliable){
    document.getElementById('alignProResult')?.classList.remove('show');
    document.getElementById('alignProApply')?.classList.remove('show');
    el.classList.add('warn');
    el.innerHTML="<strong>No reliable recommendation</strong><span>"+rec.reason+'</span><span class="phRecMeta">'+range+' · '+Math.round((rec.meanCoh||0)*100)+"% coherence</span>";
    scheduleAlignBarResize();
    return;
  }
  const confidence=Math.round(rec.confidence*100),improvement=rec.improvementDb>12?'>12':rec.improvementDb.toFixed(1);
  if(rec.noChange){
    el.classList.add('ready');
    el.innerHTML="<strong>✓ The sub and top are already aligned</strong><span>No need to change delays or polarities</span><span class=\"phRecMeta\">"+range+" · Δφ is expected "+rec.afterDeg.toFixed(0)+"° · Reliability "+confidence+'%</span>';
    scheduleAlignBarResize();
    return;
  }
  const actions=[];
  actions.push(rec.polarityInverted?"Invert sub polarity":"Keep normal polarity");
  if(rec.delayTarget)actions.push("Add "+rec.delayMs.toFixed(2)+"ms to"+(rec.delayTarget==='sub'?"Sub":"Top"));
  else actions.push("No added delay");
  el.classList.add('ready');
  el.innerHTML='<strong>'+actions.join(' · ')+"</strong><span>expected improvement "+improvement+"dB · After the change, remeasure each source that has been changed</span><span class=\"phRecMeta\">"+range+' · Δφ '+rec.beforeDeg.toFixed(0)+'°→'+rec.afterDeg.toFixed(0)+"° · Reliability "+confidence+'%</span>';
  scheduleAlignBarResize();
}

function tfPhaseSnapshot(){
  const n=TF_FFT_N/2, ph=new Float32Array(n), coh=new Float32Array(n), mag=new Float32Array(n);
  for(let k=0;k<n;k++){
    ph[k]=Math.atan2(tfPxyIm[k], tfPxyRe[k]);
    const pxySq=tfPxyRe[k]*tfPxyRe[k]+tfPxyIm[k]*tfPxyIm[k];
    coh[k]=Math.max(0,Math.min(1, pxySq/(tfPxx[k]*tfPyy[k]+1e-12)));
    mag[k]=20*Math.log10(Math.hypot(tfPxyRe[k],tfPxyIm[k])/(tfPxx[k]+1e-12)+1e-12);
  }
  return {ph,coh,mag,refPower:tfPxx.slice(),micPower:tfPyy.slice(),sr:audioCtx?audioCtx.sampleRate:48000,fftN:TF_FFT_N};
}
// Check the same crossover band used by the alignment optimizer. A captured
// window is not a successful measurement until it contains coherent signal.
function subTopCaptureQuality(snap,crossoverHz,gate=.4){
  const ratio=Math.pow(2,1/3),lo=crossoverHz/ratio,hi=crossoverHz*ratio;
  const threshold=Math.max(.55,gate),frames=snap?.frames||0;
  let checked=0,passing=0,sum=0;
  if(snap?.coh&&snap.ph&&snap.mag)for(let k=1;k<snap.coh.length;k++){
    const f=k*snap.sr/snap.fftN;if(f<lo||f>hi)continue;checked++;
    const c=Number.isFinite(snap.coh[k])?snap.coh[k]:0;sum+=c;
    if(c>=threshold&&Number.isFinite(snap.ph[k])&&Number.isFinite(snap.mag[k])&&
       snap.refPower?.[k]/Math.max(1,frames)>1e-6&&snap.micPower?.[k]/Math.max(1,frames)>1e-6)passing++;
  }
  const coverage=checked?passing/checked:0,coherence=checked?sum/checked:0;
  return {ok:frames>=12&&passing>=3&&coherence>=threshold&&coverage>=.55,coherence,coverage,passing,checked,lo,hi,frames};
}
let phMeasuring=false,phMeasureTimer=null;
function syncSubTopWorkflowUi(){
  const sync=document.getElementById('phSyncBtn');
  const sub=document.getElementById('phSubBtn');
  const top=document.getElementById('phTopBtn');
  if(sync){
    sync.classList.toggle('on',tfDelayReady);
    sync.textContent=tfDelayReady?'✓ 1 · TF '+tfDelayMs.toFixed(2)+'ms':"1 · Sync TF";
    sync.disabled=phMeasuring;
  }
  if(sub){
    sub.classList.toggle('on',!!phaseSub);
    sub.textContent=phaseSub?"✓ 2 · Sub ready":"2 · Measure Sub";
    sub.disabled=phMeasuring||!tfDelayReady;
  }
  if(top){
    top.classList.toggle('on',!!phaseTop);
    top.textContent=phaseTop?"✓ 3 · Top ready":"3 · Measure Top";
    top.disabled=phMeasuring||!tfDelayReady||!phaseSub;
  }
}
function clearSubTopSnapshots(message){
  if(phMeasuring)delayCaptureCleanup?.();
  if(phMeasureTimer){clearInterval(phMeasureTimer);phMeasureTimer=null;}
  document.getElementById('xoverF')?.removeAttribute('disabled');
  phMeasuring=false;phaseSub=null;phaseTop=null;showXover=false;alignRecommendation=null;tfSweepAcquiring=false;subTopSourceKind=null;
  const s=document.getElementById('phSubBtn');if(s)s.classList.remove('on');
  const t=document.getElementById('phTopBtn');if(t)t.classList.remove('on');
  const st=document.getElementById('phStatus');if(st){st.textContent=message||"Mute the top, measure Sub, then mute the sub and measure Top with the same signal.";st.style.color='var(--dim)';}
  syncSubTopWorkflowUi();
  updateAlignmentRecommendation();
}
function capturePhase(which,sourceKind='external'){
  if(!analyser || !analyserRef){ alert("Phase requires an active mic/reference measurement (reference on channel 2)."); return; }
  if(measureBusy()){ alert("Another measurement is active - wait for it to end."); return; }
  if(!tfDelayReady){ alert("First do step 1 — TF sync."); return; }
  if(which==='top'&&!phaseSub){ alert("First do step 2 — measuring the subwoofer alone."); return; }
  if(which==='top'&&subTopSourceKind&&sourceKind!==subTopSourceKind){alert("Measure the sub and top with the same signal source.");return;}
  phMeasuring=true;
  const btn=document.getElementById(which==='sub'?'phSubBtn':'phTopBtn');
  const other=document.getElementById(which==='sub'?'phTopBtn':'phSubBtn');
  const st=document.getElementById('phStatus');
  const label=which==='sub'?"Sub":"Top";
  if(which==='sub'){phaseSub=null;phaseTop=null;subTopSourceKind=null;}else phaseTop=null;
  alignRecommendation=null;
  if(btn)btn.classList.remove('on');
  syncSubTopWorkflowUi();
  updateAlignmentRecommendation();
  const captureContext=audioCtx,captureDelay=tfDelaySamples,captureFft=TF_FFT_N,captureXover=xoverF;
  const crossoverControl=document.getElementById('xoverF');if(crossoverControl)crossoverControl.disabled=true;
  let t=isSweepSource(sourceKind)?Math.ceil(genSweepDur+.8):4;
  const sourceLabel=sourceKind==='crossover-sweep'?"Crossover sweep":sourceKind==='external-sweep'?"External sweep":sourceKind==='pink'?"Pink noise":"External source";
  const tick=()=>{if(btn)btn.textContent='Measuring… '+Math.max(0,t);if(st){st.textContent='Measuring '+label+' · '+sourceLabel+' · Keep the other speaker muted';st.style.color='var(--accent)';}};
  tick();phMeasureTimer=setInterval(()=>{t--;tick();},1000);
  runDelayCapture(null,(snap,silent)=>{
    if(phMeasureTimer){clearInterval(phMeasureTimer);phMeasureTimer=null;}
    const quality=subTopCaptureQuality(snap,captureXover,tfCohGate);
    const unchanged=running&&audioCtx===captureContext&&tfDelayReady&&tfDelaySamples===captureDelay&&TF_FFT_N===captureFft&&xoverF===captureXover;
    const accepted=unchanged&&quality.ok;
    if(accepted){if(which==='sub'){phaseSub=snap;subTopSourceKind=sourceKind;}else phaseTop=snap;}
    showXover=!!(phaseSub||phaseTop);if(crossoverControl)crossoverControl.disabled=false;
    if(st){
      st.textContent=accepted?'✓ '+label+' ready · Coherence '+quality.coherence.toFixed(2)+' · coverage '+Math.round(quality.coverage*100)+'%':
        '⚠ '+label+' not saved · '+(snap?.reason|| (silent?'No signal on '+(silent==='mic'?'MIC':'REF'):unchanged?'Coherence '+quality.coherence.toFixed(2)+' · coverage '+Math.round(quality.coverage*100)+'% · Check MIC / REF, mute the other speaker and retry Crossover sweep':'Audio or TF settings changed — sync TF and measure again'));
      st.style.color=accepted?'#22c55e':'#f59e0b';
    }
    phMeasuring=false;syncSubTopWorkflowUi();updateAlignmentRecommendation();
  },{phaseSnapshot:true,delaySamples:captureDelay,fftN:captureFft,signalType:sourceKind,mode:'phase'});
}

function pickSubTopSource(which){
  const capture=kind=>capturePhase(which,kind);capture.preserveTfSync=true;
  const allowed=which==='top'&&subTopSourceKind?[subTopSourceKind]:['crossover-sweep','pink','external','external-sweep'];
  pickSource(capture,3200,{title:which==='sub'?"Measure Sub alone · Mute Top · Signal around the crossover":"Measure Top alone · Mute Sub · Same signal as Sub",allowed});
}
safeOn('phSubBtn','click',()=>pickSubTopSource('sub'));
safeOn('phTopBtn','click',()=>pickSubTopSource('top'));
safeOn('phClearBtn','click',function(){
  clearSubTopSnapshots();
});
safeOn('xoverF','input',function(e){
  if(phMeasuring)return;
  xoverF=parseInt(e.target.value,10);
  clearSubTopSnapshots('Crossover changed — measure Sub and Top again at this frequency.');
  const t=document.getElementById('xoverFVal'); if(t) t.textContent=xoverF+' Hz';
  updateAlignmentRecommendation();
});

const SAVE_KEY='rta_saves';
let saves=[];
function loadSaves(){ try{ const r=lsGet(SAVE_KEY); saves=r?JSON.parse(r):[]; }catch(_){ saves=[]; } }
function persistSaves(){ try{ localStorage.setItem(SAVE_KEY, JSON.stringify(saves)); }catch(_){ alert("Unable to save (full or blocked storage)."); } }
function snapshotState(name){
  return {
    id:'s'+Date.now(), name:name, date:new Date().toISOString().slice(0,10),
    target:targetMode,
    positions:eqPositions.map(p=>({name:p.name, db:Array.from(p.db)})),
    areas:areas.map(a=>({name:a.name, color:a.color, db:Array.from(a.db), show:a.show})),
    speakers:dlySpeakers.map(s=>({name:s.name, ms:s.ms})),
    anchor:dlyAnchor,
    calName: micCal ? (micCalList.find(c=>c.id===activeCalId)||{}).name||null : null
  };
}
function renderSaveList(){
  const box=document.getElementById('saveList'); if(!box) return;
  if(!saves.length){ box.innerHTML="<div class=\"sub\">No measurements saved yet.</div>"; return; }
  box.innerHTML=saves.map(s=>{
    const bits=[];
    if(s.positions&&s.positions.length) bits.push(s.positions.length+" locations");
    if(s.areas&&s.areas.length) bits.push(s.areas.length+" regions");
    if(s.speakers&&s.speakers.some(x=>x.ms!=null)) bits.push("delay");
    return '<div class="saveRow"><span class="nm" title="'+escapeHtml(s.name)+'">'+escapeHtml(s.name)+
      '</span><span class="meta">'+s.date+(bits.length?' · '+bits.join(' · '):'')+'</span>'+
      '<button data-load="'+s.id+"\">load</button><button data-rm=\""+s.id+"\">Delete</button></div>";
  }).join('');
  box.querySelectorAll('[data-load]').forEach(b=>b.addEventListener('click',()=>loadSave(b.dataset.load)));
  box.querySelectorAll('[data-rm]').forEach(b=>b.addEventListener('click',()=>{
    const s=saves.find(x=>x.id===b.dataset.rm);
    if(!confirm("Delete \""+(s?s.name:'')+'"?')) return;
    saves=saves.filter(x=>x.id!==b.dataset.rm); persistSaves(); renderSaveList();
  }));
}
function loadSave(id){
  const s=saves.find(x=>x.id===id); if(!s) return;
  if(measureBusy()){ alert("Active measurement - wait for it to end."); return; }
  if((eqPositions.length||areas.length) && !confirm("Load \""+s.name+"\"? The current measurements will be overwritten.")) return;
  eqPositions=(s.positions||[]).map(p=>{
    if(p.db) return {name:p.name, db:Float32Array.from(p.db)};
    if(p.data && audioCtx){
      const bd=p.data, bins=bd.length, nyq=audioCtx.sampleRate/2, R6=Math.pow(2,1/6);
      const db=GEQ.map(fc=>bandDbFromBins(bd, fc/R6, fc*R6, nyq, bins));
      return {name:p.name, db:Float32Array.from(db)};
    }
    return {name:p.name, db:new Float32Array(GEQ.length).fill(-120)};
  });
  areas=(s.areas||[]).map(a=>({name:a.name, color:a.color, db:Float32Array.from(a.db), show:a.show!==false}));
  if(s.speakers&&s.speakers.length){ dlySpeakers=s.speakers.map(x=>({name:x.name, ms:x.ms})); dlyAnchor=s.anchor||0; }
  if(s.target) setTarget(s.target);
  renderEqList(); renderDlySpk(); updateEqUI();
  if(eqPositions.length) computeAndShow();
  if(areas.length){ renderAreaList(); suggestAreaEQ(); }
  closeModals();
  if(s.calName && (!micCal || (micCalList.find(c=>c.id===activeCalId)||{}).name!==s.calName))
    alert("Note: this measurement was saved with calibration \""+s.calName+"\". Make sure that calibration is active.");
}
safeOn('saveBtn', 'click',()=>{ renderSaveList(); showModal(savePanel); });
safeOn('saveClose', 'click',closeModals);
safeOn('saveNowBtn', 'click',()=>{
  const inp=document.getElementById('saveName');
  const name=(inp.value||'').trim();
  if(!name){ alert("Name the measurement."); inp.focus(); return; }
  if(!eqPositions.length && !areas.length && !dlySpeakers.some(s=>s.ms!=null)){
    alert("There is nothing to save - measure first."); return; }
  saves.unshift(snapshotState(name));
  if(saves.length>40) saves=saves.slice(0,40);
  persistSaves(); renderSaveList(); inp.value='';
});
loadSaves();


function v3Toast(msg){
  const el=document.getElementById('shortcutToast'); if(!el) return;
  el.textContent=msg; el.classList.add('show');
  clearTimeout(_v3ToastTimer);
  _v3ToastTimer=setTimeout(()=>el.classList.remove('show'),1200);
}
function v3UpdateStatus(){
  const a=document.getElementById('v3AudioChip');
  const c=document.getElementById('v3CalChip');
  const r=document.getElementById('v3ResChip');
  if(a){
    if(running && audioCtx){
      const sr=Math.round(audioCtx.sampleRate/100)/10;
      a.textContent='Audio: '+sr+'k · '+fftSize;
      a.className='v3Chip live';
    }else{
      a.textContent="Audio: Off";
      a.className='v3Chip';
    }
  }
  if(c){
    if(meterUnit==='dBFS'){
      c.textContent='CAL: dBFS';
      c.className='v3Chip ok';
    }else if(calib!==0 || micCal){
      const micName=micCal ? ((micCalList.find(x=>x.id===activeCalId)||{}).name||'Mic') : null;
      c.textContent=micName ? 'CAL: '+micName : 'CAL: '+(calib>=0?'+':'')+calib+'dB';
      c.className='v3Chip ok';
    }else{
      c.textContent="CAL: Uncalibrated SPL";
      c.className='v3Chip warn';
    }
  }
  if(r){
    r.textContent='RTA 1/'+curBpo+' ▾';
    r.className='v3Chip';
  }
}
function v3ToggleButton(id){
  const el=document.getElementById(id); if(el) el.click();
}
// Keyboard bindings are managed by key-commands.js.


(function initPrefs(){
  const applyInput=(id,key)=>{ const v=lsGet(key); if(v==null) return; const el=document.getElementById(id); if(!el) return; el.value=v; el.dispatchEvent(new Event('input')); };
  applyInput('res','rta_res');
  applyInput('smooth','rta_smooth');
  applyInput('floor','rta_floor');
  applyInput('cal','rta_cal');
  applyInput('fbSens','rta_fbSens');
  const fft=lsGet('rta_fft');
  if(fft){ const btn=document.querySelector('#fftSeg button[data-n="'+fft+'"]'); if(btn) btn.click(); }
  const tgt=lsGet('rta_target');
  if(tgt) setTarget(tgt);
  const wgt=lsGet('rta_wgt');
  if(wgt && wgt!=='Z'){ weightMode=wgt; const wb=document.getElementById('wgtBtn');
    wb.textContent='dB'+wgt; wb.classList.add('on'); document.getElementById('wLbl').textContent=wgt; }
  const sm = lsGet('rta_sunmode');
  if(sm === '1'){ sunMode = true; document.body.classList.add('sun-mode'); const sb = document.getElementById('sunBtn'); if(sb) sb.classList.add('on'); }
  const aa=parseFloat(lsGet('rta_avg_alpha'));
  if(Number.isFinite(aa)){
    avgAlpha=Math.max(0.5,Math.min(0.995,aa));
    document.querySelectorAll('#avgSpeedSeg button').forEach(b=>b.classList.toggle('on', Math.abs(parseFloat(b.dataset.a)-avgAlpha)<0.001));
  }
  setAnalysisSpeed(lsGet('analysis_speed')||'normal',false);
  setEqCorrectionRange(parseFloat(lsGet('rta_eq_min')),parseFloat(lsGet('rta_eq_max')),false);
  try{localStorage.removeItem('rta_tf_delay');}catch(_){}
  resetTfAutoDelay();
  const ver=document.getElementById('ver'); if(ver) ver.textContent='V5.7.28';
  v3UpdateStatus();
})();
(function initAccent(){
  const saved=lsGet('rta_accent');
  if(saved){ applyAccent(saved==='#3ea6ff'?'#00b8ff':saved);
    document.querySelectorAll('#swatches .sw').forEach(b=>b.classList.toggle('on', b.dataset.c===saved)); }
})();
document.querySelectorAll('#swatches .sw').forEach(b=>b.addEventListener('click',function(){
  document.querySelectorAll('#swatches .sw').forEach(x=>x.classList.remove('on'));
  this.classList.add('on'); applyAccent(this.dataset.c);
}));

const sigTint=document.getElementById('sigTint');
let _lastTint='';
function updateSignalTint(){
  if(!genOn){ if(_lastTint!==''){ sigTint.classList.remove('on'); _lastTint=''; } return; }
  let rgb=null;
  if(genType==='white') rgb='rgba(235,242,250,.16)';
  else if(genType==='pink') rgb='rgba(255,120,180,.16)';
  else if(genType==='sweep'){
    const now=audioCtx?audioCtx.currentTime:0, t=((now-(sweepStartT||now))%genSweepDur)/genSweepDur;
    const hue=250-250*Math.max(0,Math.min(1,t));
    rgb='hsla('+Math.round(hue)+',90%,60%,.16)';
  }
  if(rgb){ if(rgb!==_lastTint){ sigTint.style.boxShadow='inset 0 0 140px 30px '+rgb; _lastTint=rgb; } sigTint.classList.add('on'); }
  else if(_lastTint!==''){ sigTint.classList.remove('on'); _lastTint=''; }
}

/* ===== V5 Pro Workspace ===== */
let v5WorkspaceMode='rta';


function v5SyncTargetToggle(){
  window.galNativeHost?.setDayMode?.(sunMode);
  window.galNativeHost?.setTargetVisible?.(targetVisible);
  const b=document.getElementById('v5TargetToggle'); if(!b)return;
  b.classList.toggle('on',targetVisible);
  b.textContent=targetVisible?'Target ✓':'Target';
  b.title=targetVisible?"Hide the target curve":"Display the target curve";
}

function v5SetTab(mode){
  v5WorkspaceMode=mode;
  // Only workspace buttons belong to this state. The three graph segments are
  // controlled by v54SetAnalysisView/setMode and must remain mutually exclusive.
  document.querySelectorAll('#v5ModeTabs > button[data-v5mode]').forEach(b=>b.classList.toggle('on',b.dataset.v5mode===mode));
  const ag=document.getElementById('v53AnalysisGroup');if(ag)ag.classList.toggle('on',mode==='analysis'||mode==='mr');
}
function v54SetSideRail(open){
  const isOpen=!!open;
  document.body.classList.toggle('v54-rail-collapsed',!isOpen);
  prefSet('v54_side_rail_open',isOpen?'1':'0');
  const button=document.getElementById('v54SideToggle');
  if(button){
    button.textContent=isOpen?'‹':'›';
    button.title=isOpen?"Hide sidebar":"Show sidebar";
    button.setAttribute('aria-label',button.title);
  }
  setTimeout(resize,0);
}
function v54SetAnalysisView(view,event){
  analysisView=view;document.body.classList.toggle('overview-mode',view==='overview');document.getElementById('overviewToggle')?.classList.toggle('on',view==='overview');
  if(event){event.preventDefault();event.stopImmediatePropagation();}
  closeModals();
  setAlign(false);
  const rtaBtn=document.getElementById('v53AnalysisToggle');
  const mrBtn=document.getElementById('v54MrToggle');
  const wfBtn=document.getElementById('v54WaterfallToggle');
  const tfBtn=document.getElementById('v54TfGraphToggle');
  rtaBtn?.classList.toggle('on',view==='rta');
  mrBtn?.classList.toggle('on',view==='mr');
  wfBtn?.classList.toggle('on',view==='spec');
  tfBtn?.classList.toggle('on',view==='tf');
  if(view==='tf'){
    v5SetTab('tf');
    setMode('rta');setTfOverlay(true);
  }else{
    setTfOverlay(false);
    setMode(view==='spec'?'spec':'rta');
    v5SetTab(view==='mr'?'mr':'analysis');
  }
  if(view==='overview')requestAnimationFrame(()=>window.GalOverview?.render(audioCtx?audioCtx.sampleRate/2:24000));
  // setMode('rta') supplies TF's underlying frequency canvas; restore the
  // visible selector state afterwards so TF alone remains highlighted.
  rtaBtn?.classList.toggle('on',view==='rta');
  mrBtn?.classList.toggle('on',view==='mr');
  wfBtn?.classList.toggle('on',view==='spec');
  tfBtn?.classList.toggle('on',view==='tf');
  const bottom=document.getElementById('uiBottomTools');
  if(bottom){
    const action=view==='spec'?'waterfall':view==='tf'?'tf':'analysis';
    bottom.querySelectorAll('button[data-ui-action]').forEach(b=>b.classList.toggle('on',b.dataset.uiAction===action));
  }
}
function v5OpenTf(extra){
  v54SetAnalysisView('tf');
  showModal(tfPanel);
  if(extra==='phase')setTfViewMode('phase');
  else if(extra==='coh')setTfViewMode('coherence');
  else setTfViewMode(tfViewMode);
}
function v5SyncRail(){
  const pk=document.getElementById('peakHz');
  const out=document.getElementById('v5PeakValue');
  if(pk&&out) out.textContent=pk.textContent||'—';

  const spl=document.getElementById('splNow');
  const splSide=document.getElementById('v5SplSide');
  if(spl&&splSide) splSide.textContent='SPL '+(spl.textContent||'—');

  const calState=document.getElementById('v5CalState');
  const calVal=document.getElementById('v5CalValue');
  if(calState&&calVal){
    if(micCal){
      const active=(micCalList.find(x=>x.id===activeCalId)||{}).name||'Mic CAL';
      calState.textContent='CALIBRATED';
      calState.style.color='#45d47b';
      calVal.textContent=active.length>18?active.slice(0,18)+'…':active;
    }else if(meterUnit==='dBFS'){
      calState.textContent='DIGITAL LEVEL';
      calState.style.color='var(--accent)';
      calVal.textContent='dBFS';
    }else{
      calState.textContent='SPL NOT CALIBRATED';
      calState.style.color='var(--warn)';
      calVal.textContent=(calib>=0?'+':'')+calib.toFixed(1)+' dB';
    }
  }

  const mic=document.getElementById('v5MicStatus');
  const inp=document.getElementById('v5InputStatus');
  const lat=document.getElementById('v5LatencyStatus');
  if(mic){
    mic.textContent=running?'● Mic: On':'● Mic: Off';
    mic.classList.toggle('live',running);
  }
  if(inp) inp.textContent=analyserRef?'Input: 2ch':'Input: 1ch';
  if(lat) lat.textContent=audioCtx?('Audio: '+Math.round(audioCtx.sampleRate/1000)+'k / '+fftSize):'Audio: —';
}
function v5RenderTraceRail(){
  const clear=document.getElementById('v5ClearTraces');if(clear)clear.disabled=!tfTraces.length;
  const box=document.getElementById('v5TraceList'); if(!box)return;
  if(!tfTraces.length){
    box.innerHTML='<div class="v5Minor" style="padding:8px 4px">No captured traces</div>';
    return;
  }
  box.innerHTML=tfTraces.map((t,i)=>
    '<div class="v5TraceRow" data-trace="'+i+'" style="--trace-color:'+t.color+'">'+
      '<span class="v5TraceNum" style="color:'+t.color+';border-color:'+t.color+'">'+(i+1)+'</span>'+
      '<div class="v5TraceName"><div class="v5TraceEdit"><input class="v5TraceNameInput" data-trace-name="'+i+'" value="'+escapeHtml(t.name)+'" maxlength="40" aria-label="Trace '+(i+1)+' name" title="'+escapeHtml(t.name)+' · Click to edit · Enter to save · Escape to cancel" style="color:'+t.color+'"></div>'+
      (t.type==='tf'?'<small class="v5TraceTrust '+(t.verified===true?'verified':'unverified')+'">'+(t.verified===true?'Verified':'Unverified')+'</small>':'')+'</div>'+
      '<div class="v5TraceControls">'+
      '<button class="v5TraceAction'+(t.visible===false?' off':'')+'" type="button" data-trace-eye="'+i+'" title="Show/Hide" aria-label="Show or hide trace '+(i+1)+'">◉</button>'+
      '<button class="v5TraceAction" type="button" data-trace-del="'+i+'" title="Delete" aria-label="Delete trace '+(i+1)+'">×</button></div>'+
    '</div>').join('');
  box.querySelectorAll('[data-trace-eye]').forEach(b=>b.addEventListener('click',()=>{const t=tfTraces[+b.dataset.traceEye];if(!t)return;t.visible=t.visible===false;renderTfTraceLegend();}));
  box.querySelectorAll('[data-trace-del]').forEach(b=>b.addEventListener('click',()=>{tfTraces.splice(+b.dataset.traceDel,1);renderTfTraceLegend();v3Toast("Trace deleted");}));
  box.querySelectorAll('[data-trace-name]').forEach(input=>{
    const trace=tfTraces[+input.dataset.traceName];
    input.addEventListener('focus',()=>input.select());
    input.addEventListener('change',()=>{if(tfTraces.includes(trace)&&input.value.trim()){trace.name=input.value.trim().slice(0,40);renderTfTraceLegend();}else input.value=trace.name;});
    input.addEventListener('keydown',event=>{
      if(event.key==='Enter'){event.preventDefault();input.blur();}
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();input.value=trace.name;input.blur();}
    });
  });
}
function v5InitWorkspace(){
  const tv=lsGet('rta_target_visible_v2');
  if(tv!==null) targetVisible=(tv!=='0');
  const railPref=lsGet('v54_side_rail_open');
  if(railPref==='0') v54SetSideRail(false);
  v5SyncTargetToggle();
  document.querySelectorAll('#v5ModeTabs [data-v5mode]').forEach(b=>b.addEventListener('click',()=>{
    const m=b.dataset.v5mode; v5SetTab(m);
    if(m==='analysis'){ closeModals(); setAlign(false); setTfOverlay(false); setMode(mode==='spec'?'spec':'rta'); }
    else if(m==='tf'){ setAlign(false); v5OpenTf(); }
    else if(m==='delay'){ setAlign(false); showModal(dlyPanel); }
    else if(m==='rt60'){ setAlign(false); showModal(rtPanel); }
    else if(m==='spleq'){ setAlign(false); showModal(eqPanel); updateEqUI(); }
    else if(m==='align'){ closeModals(); setTfOverlay(false); setMode('rta'); setAlign(true); }
  }));

  safeOn('v5TargetToggle','click',()=>{
    targetVisible=!targetVisible;
    prefSet('rta_target_visible_v2', targetVisible?'1':'0');
    v5SyncTargetToggle();
    v3Toast(targetVisible?"A target curve is displayed on the graph":"Target curve is hidden");
  });
  safeOn('v54SideToggle','click',()=>v54SetSideRail(document.body.classList.contains('v54-rail-collapsed')));

  safeOn('v5AddTrace','click',captureWorkspaceTrace);
  safeOn('v5ClearTraces','click',()=>{
    if(!tfTraces.length)return;
    tfTraces=[];
    renderTfTraceLegend();
    const rows=document.getElementById('tsRows');if(rows)rows.replaceChildren();
    ['tlsTraces','tlsVisible'].forEach(id=>{const e=document.getElementById(id);if(e)e.textContent='0';});
    v3Toast("All traces cleared");
  });
  // Header TF button now opens the working TF dock instead of only overlaying lines.
  const oldTf=document.getElementById('tfOverlayHdr');
  if(oldTf){
    oldTf.addEventListener('click',e=>{
      e.stopImmediatePropagation(); e.preventDefault();
      v5SetTab('tf'); v5OpenTf();
    },true);
  }

  // Mirror the important live values into the persistent rail.
  const watchIds=['peakHz','splNow','calVal'];
  watchIds.forEach(id=>{
    const el=document.getElementById(id);
    if(el) new MutationObserver(v5SyncRail).observe(el,{subtree:true,characterData:true,childList:true});
  });
  v5RenderTraceRail();
  v5SyncRail();
  setInterval(v5SyncRail,900);
}
setTimeout(v5InitWorkspace,0);


/* ===== V5.2 Clean Bottom Bar + I/O Dock ===== */
let v52IoOpen=false;
let v52MeasDbfs=-120, v52RefDbfs=-120;
let v52MeasPeakDbfs=-120, v52RefPeakDbfs=-120, v52PeakAt=0, v52MeterPaintAt=0;

function v52SetIo(open){
  v52IoOpen=!!open;
  if(window.setAudioPreferences){
    document.getElementById('v52IODock')?.classList.toggle('open',v52IoOpen);
    window.setAudioPreferences(v52IoOpen);
    if(v52IoOpen)v52RefreshDevices();
    return;
  }
  const dock=document.getElementById('v52IODock');
  const stage=document.getElementById('stage');
  const btn=document.getElementById('v52IoBtn');
  if(dock) dock.classList.toggle('open',v52IoOpen);
  if(stage){
    stage.classList.toggle('v52-io-open',v52IoOpen);
    requestAnimationFrame(()=>{
      if(v52IoOpen && dock) stage.style.setProperty('--v52-io-h',Math.ceil(dock.getBoundingClientRect().height)+'px');
      else stage.style.removeProperty('--v52-io-h');
      if(typeof resize==='function')resize();
    });
  }
  if(btn) btn.classList.toggle('on',v52IoOpen);
  if(v52IoOpen){
    if(genPanel.classList.contains('open'))v53SetGeneratorDock(false);
    closeModals();
    setAlign(false);
    v52RefreshDevices();
  }else{
    const label=document.getElementById('uiDrawerLabel');
    if(document.body.classList.contains('ui-workspace-drawer')&&(!label||label.textContent.trim()==='I/O & AUDIO')){
      document.body.classList.remove('ui-workspace-drawer');
      document.getElementById('uiWorkspaceBackdrop')?.classList.remove('open');
    }
  }
}

async function v52RefreshDevices(){
  const sel=document.getElementById('v52DeviceSelect'); if(!sel || !navigator.mediaDevices?.enumerateDevices)return;
  try{
    const devs=(await galInputDevices()).filter(d=>d.kind==='audioinput');
    const cur=sel.value;
    sel.innerHTML='';
    if(!devs.length){
      const o=document.createElement('option');o.textContent='Default browser input';o.value='';sel.appendChild(o);
    }else{
      devs.forEach((d,i)=>{
        const o=document.createElement('option');
        o.value=d.deviceId;o.textContent=d.label||('Audio Input '+(i+1));sel.appendChild(o);
      });
      if([...sel.options].some(o=>o.value===cur))sel.value=cur;
    }
  }catch(e){}
}

function v52DbToPct(db){
  if(!Number.isFinite(db))return 0;
  return Math.max(0,Math.min(100,(db+72)/72*100));
}
function v52UpdateLiveMeters(){
  if(!running) return;
  const now=performance.now();
  const meas=Number.isFinite(smoothedDbfs)?smoothedDbfs:-120;
  let ref=-120;
  if(analyserRef && refChannel >= 0){
    if(!timeDataRef || timeDataRef.length!==analyserRef.fftSize) timeDataRef=new Float32Array(analyserRef.fftSize);
    analyserRef.getFloatTimeDomainData(timeDataRef);
    ref=levelDb(timeDataRef,2048);
  }
  const smooth=(old,next)=>next>old ? old+(next-old)*.62 : old+(next-old)*.055;
  // Share the bottom microphone meter envelope without a second smoothing pass.
  v52MeasDbfs=meas;
  v52RefDbfs=refChannel < 0 ? -120 : smooth(v52RefDbfs,ref);
  if(refChannel < 0) v52RefPeakDbfs = -120;
  v52MeasPeakDbfs=lvlPeak;
  if(v52RefDbfs>v52RefPeakDbfs || now-v52PeakAt>1400) v52RefPeakDbfs=v52RefDbfs;
  if(now-v52PeakAt>1400) v52PeakAt=now;
  if(now-v52MeterPaintAt<50)return;
  v52MeterPaintAt=now;
  const paint=(fill,peak,value,quick,db,peakDb)=>{
    if(fill){fill.style.width=v52DbToPct(db)+'%';fill.classList.toggle('clip',db>-1);}
    if(peak)peak.style.left=v52DbToPct(peakDb)+'%';
    const noSignal=db<=-110;
    if(value)value.textContent=noSignal?'NO SIG':db.toFixed(1)+' dBFS';
    if(quick)quick.textContent=noSignal?'NO SIG':db.toFixed(1)+' dB';
  };
  paint(document.getElementById('v52MeasMeter'),document.getElementById('v52MeasPeak'),document.getElementById('v52MeasDb'),document.getElementById('v52MeasQuick'),v52MeasDbfs,v52MeasPeakDbfs);
  paint(document.getElementById('v52RefMeter'),document.getElementById('v52RefPeak'),document.getElementById('v52RefDb'),document.getElementById('v52RefQuick'),v52RefDbfs,v52RefPeakDbfs);
  const ml=document.getElementById('v52MeasLed'), rl=document.getElementById('v52RefLed');
  if(ml){ml.classList.toggle('live',true);ml.classList.toggle('clip',v52MeasDbfs>-1);}
  if(rl){rl.classList.toggle('live',!!analyserRef && refChannel>=0);rl.classList.toggle('clip',v52RefDbfs>-1);}
}
window.getLiveInputMeterSnapshot=function(){
  return {
    running:!!running,
    micDb:running&&Number.isFinite(smoothedDbfs)?smoothedDbfs:-120,
    refDb:running&&analyserRef&&refChannel>=0&&Number.isFinite(v52RefDbfs)?v52RefDbfs:-120,
    micPeakDb:running&&Number.isFinite(lvlPeak)?lvlPeak:-120,
    refPeakDb:running&&analyserRef&&refChannel>=0&&Number.isFinite(v52RefPeakDbfs)?v52RefPeakDbfs:-120
  };
};
function v52UpdateUi(){
  if(running) v52UpdateLiveMeters();

  const sr=audioCtx?audioCtx.sampleRate:0;
  const srq=document.getElementById('v52SrQuick'); if(srq)srq.textContent=sr?(Math.round(sr/100)/10+' kHz'):'— kHz';
  const srf=document.getElementById('v52SampleRate'); if(srf)srf.value=sr?(sr+' Hz'):'—';
  const fq=document.getElementById('v52FftQuick'); if(fq)fq.textContent='FFT '+fftSize;

  const calq=document.getElementById('v52CalQuick');
  if(calq)calq.textContent=micCal?'CAL ✓':(meterUnit==='dBFS'?'dBFS':'CAL '+(calib>=0?'+':'')+calib.toFixed(1));
  const mc=document.getElementById('v52MicCalState');
  if(mc){
    const active=(micCalList.find(x=>x.id===activeCalId)||{}).name;
    mc.textContent=micCal?(active||'Loaded'):'None';
    mc.style.color=micCal?'#6fd994':'';
  }
  const sc=document.getElementById('v52SplCalState'); if(sc)sc.textContent=(calib>=0?'+':'')+calib.toFixed(1)+' dB';
  const so=document.getElementById('v53SplOffset');if(so&&document.activeElement!==so)so.value=String(calib);
  const us=document.getElementById('v52UnitState'); if(us)us.textContent=meterUnit;
  const as=document.getElementById('v52AudioState'); if(as){as.textContent=running?'Running':'Stopped';as.style.color=running?'#6fd994':'';}

  const fs=document.getElementById('v52FftSelect'); if(fs && document.activeElement!==fs)fs.value=String(fftSize);
  const rs=document.getElementById('v52ResSelect'); if(rs && document.activeElement!==rs)rs.value=String(curBpo);

  const fr=document.getElementById('v52FreezeBtn'); if(fr)fr.classList.toggle('on',frozen);
}

function v52Init(){
  const micArea=document.getElementById('v53MicCalArea');
  if(micArea&&calPanel)micArea.appendChild(calPanel);
  safeOn('v52IOClose','click',()=>v52SetIo(false));
  safeOn('v52FreezeBtn','click',()=>{const b=document.getElementById('freezeBtn');if(b)b.click();setTimeout(v52UpdateUi,0);});
  safeOn('v52CaptureBtn','click',()=>{const b=document.getElementById('saveBtn');if(b)b.click();});
  window.v53ToggleMicCal=function(){
    if(!micArea)return;
    const open=!micArea.classList.contains('open');
    micArea.classList.toggle('open',open);
    const button=document.getElementById('v52OpenMicCal');if(button)button.classList.toggle('on',open);
    if(open){renderCalList();requestAnimationFrame(()=>{micArea.scrollIntoView({block:'nearest',behavior:'smooth'});const d=document.getElementById('v52IODock'),s=document.getElementById('stage');if(d&&s)s.style.setProperty('--v52-io-h',Math.ceil(d.getBoundingClientRect().height)+'px');resize();});}
    else {requestAnimationFrame(()=>resize());}
  };
  const calClose=document.getElementById('calClose');if(calClose)calClose.addEventListener('click',e=>{e.stopImmediatePropagation();if(micArea)micArea.classList.remove('open');resize();},true);
  safeOn('v52OpenOldIo','click',()=>{
    const card=document.getElementById('v53AdvancedIo')?.closest('.v52IOCard');
    if(card)card.classList.toggle('advanced-open');
  });
  safeOn('v52UnitToggle','click',()=>{
    const next=meterUnit==='dBFS'?'SPL':'dBFS';
    const b=[...document.querySelectorAll('#unitSeg button')].find(x=>x.dataset.u===next);
    if(b)b.click();
    v52UpdateUi();
  });
  safeOn('v52FftSelect','change',e=>{
    const n=parseInt(e.target.value,10);
    const old=document.getElementById('fft');
    if(old){old.value=String(n);old.dispatchEvent(new Event('change',{bubbles:true}));}
    else setFft(n);
    v52UpdateUi();
  });
  safeOn('v52ResSelect','change',e=>{
    const old=document.getElementById('res');
    if(old){old.value=e.target.value;old.dispatchEvent(new Event('input',{bubbles:true}));}
    v52UpdateUi();
  });
  safeOn('v52DeviceSelect','change',async e=>{activeInId=e.target.value||'';userPickedIn=!!activeInId;if(running)await switchInput(activeInId);else v3Toast("The input will start when you click Start microphone");});
  safeOn('multiInputOverlay','change',e=>window.GalMultiInput?.setEnabled(e.target.checked));
  safeOn('multiInputRequested','change',async()=>{if(running)await switchInput(activeInId);});
  safeOn('v52MeasSelect','change',async e=>{measChannel=parseInt(e.target.value,10)||0;if(measChannel===refChannel){refChannel=measChannel?0:1;document.getElementById('v52RefSelect').value=String(refChannel);}if(running)await switchInput(activeInId);});
  safeOn('v52RefSelect','change',async e=>{refChannel=Number(e.target.value);referenceExplicitlyNone=refChannel<0;if(refChannel===measChannel){measChannel=refChannel?0:1;document.getElementById('v52MeasSelect').value=String(measChannel);}if(running)await switchInput(activeInId);});
  safeOn('v53SplOffset','input',e=>{calib=parseFloat(e.target.value)||0;const old=document.getElementById('cal');if(old){old.value=String(calib);old.dispatchEvent(new Event('input',{bubbles:true}));}prefSet('rta_cal',calib);v52UpdateUi();});
  safeOn('v53OutputSelect','change',async e=>{const ok=await applyOutput(e.target.value);if(!ok)v3Toast("Output selection is not supported in this browser");});
  safeOn('v53ExportPng','click',()=>document.getElementById('pngBtn')?.click());
  safeOn('v53ExportCsv','click',()=>document.getElementById('csvBtn')?.click());

  if(navigator.mediaDevices?.addEventListener)navigator.mediaDevices.addEventListener('devicechange',v52RefreshDevices);
  v52RefreshDevices();
  populateInputs().then(()=>{
    const old=document.getElementById('outSel'),out=document.getElementById('v53OutputSelect');
    if(old&&out)out.innerHTML=old.innerHTML;
  });
  v52UpdateUi();
  setInterval(v52UpdateUi,500);
}
setTimeout(v52Init,0);

const HELP={
  mRta:"Spectrum display — power by frequency, in real time.",
  mSpec:"Waterfall: spectrum over time.",
  sunBtn:"Sunlight mode: bright background and high contrast for field work.",
  swatches:"Application color — also changes the color of the bars in the graph.",
  helpBtn:"Help mode: Hover over any button to get an explanation.",
  guideBtn:"An organized guide for each measurement and the recommended work order in the field.",
  genBtn:"Signal generator: pink/white noise, sine or sweep.\nfor measuring and adjusting the system.",
  eqBtn:"Response measurement: single-channel (mic vs. target)\nor two-channel (mic + reference = TF).",
  calBtn:"Microphone calibration: load a REW calibration file to compensate for the microphone response.",
  dlyBtn:"Delay measurement: the delay time between speakers.\nsub/top alignment with anchor speaker.",
  rtBtn:"RT60: Measurement of room reverberation time,\nby octave bands. Requires a real room.",
  wgtBtn:"Meter weighting: dBZ (unweighted), dBA (A-weighted), or dBC (C-weighted). Click to cycle.",
  leqBtn:"Reset Leq: restart the average level measurement from now.",
  tfTraceBtn:"Captures the current TF curve and leaves it on the graph for comparison to the next measurement.",
  tfAutoDelayBtn:"TF synchronization: measures three times the time difference between Reference and the microphone and aligns the phase. Does not adjust delay between speakers.",
  resetPeakBtn:"Instant reset of all peak hold marks.",
  avgSpeedSeg:"Determines how quickly the average reacts to changes. Fast = quick response, slow = stable display.",
  peakBtn:"Peak Hold: Keeps the peaks on the screen.",
  avgBtn:"Averaging: stabilizes the display over time.",
  meterModeSeg:"Meters: RMS (averaged level) or Peak. Applies to all meters.",
  fftSeg:"FFT: Accuracy vs. Speed. Accurate = better bass,\nfast = better performance.",
  freezeBtn:"Freeze: Saves a curve for comparison,\nwith the peak frequencies marked.",
  fbBtn:"Feedback detector: identify ringing frequencies and suggested EQ cuts.",
  stopBtn:"Reset Session: Clears\nmeasurements and settings without turning off the microphone.",
  pngBtn:"Export screenshot (PNG).",
  csvBtn:"Export the data as a CSV file.",
  inSel:"Input source: Select microphone / sound card.",
  outSel:"Output device for the generator signal.",
  genOnBtn:"Starts/stops the generator signal.",
  floor:"Noise floor: the lower threshold of the display.",
  cal:"SPL calibration: match a reference meter to display calibrated dB SPL.",
  autoCalBtn:"Automatic calibration against 1kHz pistonphone.",
  genLvl:"generator signal strength. Start low!",
  genFreq:"Sine frequency (slider).",
  genFreqNum:"Type an exact sine frequency.",
  genSweep:"The duration of the sweep cycle.",
  smooth:"Smoothing: softens jumps in the display.",
  res:"Resolution: octave band spacing, from 1/3 to 1/48 octave.",
  respModeSeg:"Single-channel (mic vs. target) or two-channel\n(mic + reference = real TF).",
  eqModeSeg:"EQ display: Graphic (31 bands) or Parametric (frequency/gain/Q).",
  tfModeSeg:"Correction display: graphic or parametric.",
  tgtSeg:"Target curve: flat (neutral) or\nHouse (slightly increased bass, lowered treble).",
  eqMeasBtn:"Measure a new location (5s). Measure several\npositions — the correction is the average.",
  eqResetBtn:"Clear all locations.",
  areaMeasBtn:"Measure a new area (up to 4). To compare\ndifferent sides of the circle.",
  areaEqBtn:"Calculate average EQ correction for all zones.",
  dlyMeasBtn:"Measure total path time three times. For speaker alignment, use only Δ relative to the anchor.",
  dlyLoopbackBtn:"Loopback check: send the same signal to both inputs. The result should be close to 0 ms.",
  dlyUnitSeg:"Choose time display in ms or approximate distance in meters. Meters require calibration against a known distance.",
  dlyKnownDistance:"The actual measured distance between the center of the speaker and the microphone during the distance calibration.",
  dlyDistanceCalBtn:"Place the microphone at the known distance and click here. The calibration reduces the system time and is rejected if the entered distance is not possible according to the measured arrival time.",
  dlyCountSeg:"Number of speakers to align (2/4/6).",
  dlyReset:"Clear the delay measurements.",
  phSyncBtn:"Step 1: Keep only the top speaker active. Sync compensates for the signal-path difference between MIC and REF.",
  phSubBtn:"Step 2: Opens a selection of internal pink noise or an external source and captures three seconds of the subwoofer alone. The top must be muted.",
  phTopBtn:"Step 3: Opens the same signal selection and captures three seconds of the top alone. The subwoofer must be muted.",
  xoverF:"Actual crossover frequency. The optimizer checks a third of an octave around this frequency.",
  phRecommendation:"Crossover alignment recommendation: speaker to delay, delay in ms, polarity, expected improvement and confidence.",
  rtRunBtn:"Start RT60 measurement: play noise, then stop to measure decay.",
  rtLevel:"Measurement signal level. Adjust before starting.",
  rtRange:"Required decay range. A lower range is easier to measure in a quiet room but less accurate.",
  tfOverlayHdr:"Show/hide the mic and reference curves\ntogether on the main graph.",
  tfOverlayBtn:"Leaves the mic and reference curves on the main\ngraph even when the panel is closed.",
  tfAutoDelayBtn:"TF synchronization only: compensates for the difference between MIC and Reference paths. Perform once after changing connection or microphone position.",
  tfVerifyBtn:"Step 2: Opens source selection, activates internal signal if selected, collects two seconds and verifies phase and coherence before Trace or EQ.",
  tfPhaseToggleBtn:"Shows/hides the phase graph (green).",
  tfCohToggleBtn:"Shows/hides the coherence graph (dashed red).",
  saveBtn:"Saved Measurements: Save and load\nmeasurements by location and date.",
  exportJsonBtn:"Export the entire session to a JSON file for transfer between devices.",
  importJsonBtn:"Import a saved session JSON file.",
  refCurveBtn:"Saves current response as\n\"before\" curve to compare after EQ change.",
  cutOnlySeg:"Cut only: apply EQ cuts without boosts to preserve headroom and protect drivers.",
  geqShowBtn:"Show or hide the EQ correction display below the graph.",
  combBtn:"Phase cancellation test (comb): detects periodic\nripples in the graph and estimates the time difference that causes them.",
  v3ResChip:"RTA Resolution: Choose 1/3, 1/6, 1/12, 1/24 or 1/48 octave.",
  v5TargetToggle:"Target: Shows or hides the target curve on the graph.",
  v5AddTrace:"Capture Trace: Saves a snapshot of the current curve for comparison.",
  v5EqWorkspace:"Shows or completely hides the EQ display. The arrow inside the panel is only for collapsing the content.",
  v5ResetSession:"Resets measurements, traces and EQ results after asking for confirmation.",
  v54SideToggle:"Opens or closes the measurement bar on the left.",
  v52IoBtn:"I/O: selection of sound card, channels, resolution and calibration.",
  v52AutoDelayBtn:"TF sync: compensates the time difference between MIC 1 and REF 2 for TF and phase graphs only. It is not a delay that is added to the speaker.",
  v52GenBtn:"Opens the generator at the bottom without covering the graph.",
  v52FreezeBtn:"Freezes or restores the live view.",
  v52CaptureBtn:"Open saved measurements and captures.",
  geqDockToggle:"Collapse or expand the EQ correction display.",
  geqCutMode:"Choose Full or Cut only correction. Applies to SPL, Areas and TF.",
  tfSwapBtn:"Switches between the microphone channel and the reference channel.",
  tfMeasBtn:"Measures the response for 6 seconds and calculates EQ corrections.",
  tfCsvBtn:"Downloads the TF measurement result as a CSV file.",
  tfTraceClearBtn:"Deletes all captured Traces.",
  v52OpenMicCal:"Opens the list of microphone calibration files.",
  v52UnitToggle:"Toggles the meter between dB SPL and dBFS.",
  v52OpenOldIo:"Opens advanced I/O settings and export operations."
};
let helpMode=false;
const helpTip=document.createElement('div'); helpTip.id='helpTip'; document.body.appendChild(helpTip);
safeOn('helpBtn', 'click',function(){
  helpMode=!helpMode; this.classList.toggle('on',helpMode); document.body.classList.toggle('help-on',helpMode);
  if(!helpMode) helpTip.style.display='none';
});
function helpTextFor(target){
  let txt=null;
  const idEl=target.closest && target.closest('[id]'); if(idEl) txt=HELP[idEl.id];
  if(!txt && target.closest){
    const cEl=target.closest('.tgtSeg'); if(cEl) txt=HELP.tgtSeg;
    const cut=target.closest('#geqCutMode');if(cut)txt=HELP.geqCutMode;
    const mode=target.closest('[data-v5mode]');if(!txt&&mode){const names={analysis:"RTA and Waterfall: Live Spectrum Analysis.",tf:"TF: Live comparison between the microphone and reference and measurement of response.",delay:"Delay Finder: measuring time difference between channels and speakers.",rt60:"RT60: Room reverberation time measurement.",spleq:"SPL / EQ: Single-channel response measurement and EQ recommendations.",align:"Sub / Top: phase and delay alignment around the crossover."};txt=names[mode.dataset.v5mode];}
  }
  if(!txt && idEl){const labelled=idEl.getAttribute('aria-label')||idEl.getAttribute('title');if(labelled)txt=labelled;}
  if(!txt && target.closest){const control=target.closest('button,select,input,[role="button"]');if(control){const name=(control.getAttribute('aria-label')||control.getAttribute('title')||control.textContent||'').trim().replace(/\s+/g,' ');if(name)txt=name+" — Control is available in this mode.";}}
  return txt;
}
function showHelpTip(txt,cx,cy){
  if(!txt){ helpTip.style.display='none'; return; }
  helpTip.textContent=txt; helpTip.style.whiteSpace='pre-line'; helpTip.style.display='block';
  const x=Math.max(8,Math.min(cx+14, innerWidth-helpTip.offsetWidth-10));
  const y=Math.max(8,Math.min(cy+16, innerHeight-helpTip.offsetHeight-10));
  helpTip.style.left=x+'px'; helpTip.style.top=y+'px';
}
document.addEventListener('mousemove',e=>{
  if(!helpMode) return;
  showHelpTip(helpTextFor(e.target), e.clientX, e.clientY);
});
document.addEventListener('focusin',e=>{
  if(!helpMode) return;
  const txt=helpTextFor(e.target); if(!txt){ helpTip.style.display='none'; return; }
  const r=e.target.getBoundingClientRect();
  showHelpTip(txt, r.left, r.bottom);
});
document.addEventListener('pointerdown',e=>{
  if(!helpMode || e.pointerType==='mouse') return;
  if(e.target.closest && (e.target.closest('#helpBtn') || e.target.closest('#sunBtn'))) return;
  const txt=helpTextFor(e.target);
  if(txt){ e.preventDefault(); e.stopPropagation(); showHelpTip(txt, e.clientX, e.clientY); }
}, true);

(function plexus(){
  const g=document.getElementById('pcbTraces'); if(!g) return;
  const NS='http://www.w3.org/2000/svg', W=600,H=200, N=42, LINK=54;
  let s=90210; const rnd=()=>{ s=(s*1103515245+12345)&0x7fffffff; return s/0x7fffffff; };
  const nodes=[], dots=[];
  const linePath=document.createElementNS(NS,'path');
  linePath.setAttribute('stroke','#5ab0ff'); linePath.setAttribute('stroke-width','0.4');
  linePath.setAttribute('fill','none'); linePath.setAttribute('opacity','0.5'); g.appendChild(linePath);
  for(let i=0;i<N;i++){
    const n={x:rnd()*W,y:rnd()*H,vx:(rnd()-0.5)*0.12,vy:(rnd()-0.5)*0.12,r:0.5+rnd()*1.6};
    nodes.push(n);
    const c=document.createElementNS(NS,'circle'); c.setAttribute('r',n.r.toFixed(1));
    c.setAttribute('fill','#9fd4ff'); c.setAttribute('opacity',(0.4+rnd()*0.5).toFixed(2));
    g.appendChild(c); dots.push(c);
  }
  let last=0;
  function frame(t){
    requestAnimationFrame(frame);
    if(t-last<70) return;
    if(document.hidden) return;
    last=t;
    let d='';
    for(const n of nodes){ n.x+=n.vx; n.y+=n.vy; if(n.x<0||n.x>W)n.vx*=-1; if(n.y<0||n.y>H)n.vy*=-1; }
    for(let i=0;i<N;i++){ dots[i].setAttribute('cx',nodes[i].x.toFixed(1)); dots[i].setAttribute('cy',nodes[i].y.toFixed(1)); }
    for(let i=0;i<N;i++) for(let j=i+1;j<N;j++){
      const dx=nodes[i].x-nodes[j].x, dy=nodes[i].y-nodes[j].y, d2=dx*dx+dy*dy;
      if(d2<LINK*LINK) d+='M'+nodes[i].x.toFixed(1)+' '+nodes[i].y.toFixed(1)+'L'+nodes[j].x.toFixed(1)+' '+nodes[j].y.toFixed(1);
    }
    linePath.setAttribute('d', d);
  }
  requestAnimationFrame(frame);
})();

function reviveAudio(){ if(running && audioCtx && audioCtx.state==='suspended') audioCtx.resume(); }
if(navigator.mediaDevices && navigator.mediaDevices.addEventListener){
  navigator.mediaDevices.addEventListener('devicechange',()=>{ if(running) populateInputs(); });
}
document.addEventListener('visibilitychange',()=>{ if(!document.hidden) reviveAudio(); });
window.addEventListener('focus',reviveAudio);
resize();
if('ResizeObserver' in window){
  const _ro=new ResizeObserver(()=>{ resize(); });
  _ro.observe(document.getElementById('stage'));
}
if('serviceWorker' in navigator){
  window.addEventListener('load',()=>{
    navigator.serviceWorker.register('sw.js').then(reg=>{
      reg.addEventListener('updatefound',()=>{
        const sw=reg.installing; if(!sw) return;
        sw.addEventListener('statechange',()=>{
          if(sw.state==='installed' && navigator.serviceWorker.controller){
            const el=document.getElementById('ver');
            if(el){ el.textContent+=" · New version available — refresh"; el.style.color='var(--warn)'; }
          }
        });
      });
    }).catch(()=>{});
  });
}
