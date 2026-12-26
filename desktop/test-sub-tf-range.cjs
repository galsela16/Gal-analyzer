const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../js/app-core.js'),'utf8');
function extract(name){const start=source.indexOf('function '+name+'(');let i=source.indexOf('{',start),depth=1;for(i++;depth;i++){if(source[i]==='{')depth++;if(source[i]==='}')depth--;}return source.slice(start,i)}
const n=8192,sr=48000,snap={sr,coh:new Float32Array(n),mag:new Float32Array(n)};
for(let k=1;k<n;k++){const f=k*sr/(n*2);if(f>=25&&f<=120)snap.coh[k]=.95;}
const data=new Float32Array(n).fill(-120);data[20]=-35;
const scope={window:{},Math,Number,Date,TF_FFT_N:n*2,tfMeasurementProfile:'full',tfSubUpperHz:120,tfCohGate:.4,tfConfidenceHistory:[],eqMinFreq:25,eqMaxFreq:16000,GEQ:[31.5,40,50,63,80,100,125,160,200,250,315,400,500,630,800,1000,1250,1600,2000,2500,3150,4000,5000,6300,8000,10000,12500,16000],running:true,analyserRef:{},audioCtx:{sampleRate:sr},floatData:data,floatDataRef:data,refChannel:1,tfCurrentSnapshot:()=>snap};
vm.createContext(scope);vm.runInContext(['tfMeasurementBand','tfWorkflowSignalPresent','evaluateTfVerification','tfWorkflowQuality','selectMedian','tfBandConfidence','tfHasReferenceSignal'].map(extract).join('\n'),scope);
assert.equal(scope.tfBandConfidence(snap).label,'LOW');assert(!scope.tfWorkflowQuality().ok);
scope.tfMeasurementProfile='sub';scope.tfConfidenceHistory.length=0;
assert.equal(scope.tfBandConfidence(snap).label,'HIGH');assert(scope.tfWorkflowQuality().ok);assert(scope.tfHasReferenceSignal());
const highOnly=new Float32Array(n).fill(-120);highOnly[341]=-30;assert(!scope.tfWorkflowSignalPresent(highOnly),'High-frequency energy accepted as bass signal');
snap.coh.fill(.05);assert.equal(scope.tfBandConfidence(snap).label,'LOW');assert(!scope.tfWorkflowQuality().ok,'Low-coherence bass accepted');
scope.tfMeasurementProfile='full';assert(scope.tfWorkflowSignalPresent(highOnly),'Full range input detection regressed');
console.log(JSON.stringify({pass:true,subBandHz:[25,120],bassAcceptedWithoutHighFrequencies:true,lowCoherenceRejected:true,sparseBassPeakDetected:true,highOnlyRejectedInSubMode:true,fullRangePreserved:true}));
