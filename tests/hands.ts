import type {SessionMode} from '../src/types/contracts';

/** Hands WD 2024-06-05 / WebIDL 622910c. Real extension, frame clock and
 * separately injected populated realms; controlled backend changes are restored. */
export async function handCases(mode: SessionMode) {
  'use strict';
  const w=window as any, passed:string[]=[], measurements:any[]=[];
  const names=['wrist','thumb-metacarpal','thumb-phalanx-proximal','thumb-phalanx-distal','thumb-tip',...['index-finger','middle-finger','ring-finger','pinky-finger'].flatMap(f=>['metacarpal','phalanx-proximal','phalanx-intermediate','phalanx-distal','tip'].map(b=>`${f}-${b}`))];
  function check(v:unknown,label:string) {if(!v)throw new Error(`${mode}: ${label}`);passed.push(label);}
  function throws(fn:()=>unknown,name:string,label:string) {let e:any;try{fn();}catch(error){e=error;}check(e?.name===name,`${label} (got ${e})`);}
  async function rejects(p:Promise<any>,name:string,label:string) {let e:any;try{await p;}catch(error){e=error;}check(e?.name===name,label);}
  function request(options:any,realm:any=w) {return new Promise<any>((resolve,reject)=>{
    const b=document.createElement('button');b.id='reference-space-session';b.textContent='Start hand contract';b.style.cssText='position:fixed;top:0;left:0;z-index:2147483647';
    b.onclick=()=>{b.remove();const binding=realm===w?other:w;binding.XRSystem.prototype.requestSession.call(realm.navigator.xr,mode,options).then(resolve,reject);};document.body.append(b);
  });}
  const sessions:any[]=[],canvases:any[]=[],child=document.createElement('iframe');child.src='/hands-isolated';
  const ready=new Promise<void>(resolve=>{child.onload=()=>resolve();});document.body.append(child);await ready;const other=child.contentWindow as any;
  const frame=(s:any,fn:(f:any)=>any)=>new Promise<any>((resolve,reject)=>{const timeout=setTimeout(()=>reject(new Error('hand frame timeout')),15000);s.requestAnimationFrame((t:number,f:any)=>{clearTimeout(timeout);try{resolve(fn(f));}catch(e){reject(e);}});});
  async function setup(options:any,realm:any=w) {const s=await request(options,realm);sessions.push(s);const c=realm.document.createElement('canvas');canvases.push(c);const g=c.getContext('webgl2');await g.makeXRCompatible();const l=new realm.XRWebGLLayer(s,g);s.updateRenderState({baseLayer:l});return {s,l,base:await s.requestReferenceSpace(mode==='inline'?'viewer':'local')};}
  function unchanged(output:Float32Array,fn:()=>unknown,name:string,label:string) {output.fill(12345);throws(fn,name,label);check(output.every(v=>v===12345),label+' leaves buffer unchanged');}
  const close=(a:number[],b:number[])=>a.length===b.length&&a.every((v,i)=>Math.abs(v-b[i])<1e-5);
  function collection(hand:any,owner:any) {
    const joints=[...hand.values()];
    check(hand.size===25 && joints.length===25 && new Set(joints).size===25,'25 unique ordered joint identities');
    check(Object.getPrototypeOf(hand)===owner.XRHand.prototype,'hand relevant realm prototype');
    check(Object.keys(hand).length===0 && !('joints' in hand),'no exposed backing Map');
    for(const realm of [w,other]) {
      const p=realm.XRHand.prototype;
      check(p[Symbol.iterator]===p.entries,'iterator is entries alias');
      for(const [name,arity] of [['get',1],['keys',0],['values',0],['entries',0],['forEach',1]] as const) {
        const d=Object.getOwnPropertyDescriptor(p,name)!;check(d.enumerable&&d.writable&&d.configurable&&p[name].length===arity,'operation descriptors and arities');
      }
      const size=Object.getOwnPropertyDescriptor(p,'size')!;
      check(size.enumerable&&size.configurable&&!size.set&&size.get!.call(hand)===25,'readonly size prototype descriptor');
      check([...p.keys.call(hand)].join()===names.join(),'borrowed keys preserve enum ordering');
      check([...p.values.call(hand)].every((j,i)=>j===joints[i]),'borrowed values preserve identities');
      check([...p.entries.call(hand)].every(([n,j],i)=>n===names[i]&&j===joints[i]),'borrowed entries preserve order and identities');
      check([...p[Symbol.iterator].call(hand)].every(([n,j],i)=>n===names[i]&&j===joints[i]),'default pair iterable order');
      for(const key of ['wrist',new String('wrist'),{toString:()=> 'wrist'},{[Symbol.toPrimitive]:(hint:string)=>{check(hint==='string','enum string hint');return 'wrist';}}])check(p.get.call(hand,key)===joints[0],'enum ToString accepts valid converted names');
      for(const key of [undefined,null,42,Symbol('wrist'),'invalid',{toString:()=> 'invalid'}])throws(()=>p.get.call(hand,key),'TypeError','invalid enum and Symbol conversion');
      throws(()=>p.get.call(hand),'TypeError','get requires one argument');
      const sentinel={};let caught;try{p.get.call(hand,{toString(){throw sentinel;}});}catch(e){caught=e;}check(caught===sentinel,'throwing coercion propagates unchanged');
      let calls=0;const thisArg={};p.forEach.call(hand,function(this:any,j:any,n:any,h:any){check(this===thisArg&&j===joints[calls]&&n===names[calls++]&&h===hand,'callback thisArg arguments and order');},thisArg);
      check(calls===25,'callback visits all 25 joints');
      caught=null;try{p.forEach.call(hand,()=>{throw sentinel;});}catch(e){caught=e;}check(caught===sentinel,'callback exception propagates');
      for(const cb of [undefined,null,{},42])throws(()=>p.forEach.call(hand,cb),'TypeError','callback conversion');
      const a=p.entries.call(hand),b=p.entries.call(hand),ip=Object.getPrototypeOf(a),next=ip.next;
      check(Object.prototype.toString.call(a)==='[object XRHand Iterator]','WebIDL iterator tag');
      check(Object.getOwnPropertyDescriptor(ip,'next')!.enumerable&&next.length===0,'iterator next descriptor and arity');
      check(a[Symbol.iterator]()===a&&a.next().value[1]===joints[0]&&b.next().value[1]===joints[0]&&a.next().value[1]===joints[1],'independent iterator cursors');
      const borrowed=Object.getPrototypeOf(owner.XRHand.prototype.entries.call(hand)).next;
      check(borrowed.call(b).value[1]===joints[1],'borrowed cross-realm iterator next');
      for(let i=2;i<25;i++)check(next.call(a).value[1]===joints[i],'iterator next order');
      for(let i=0;i<2;i++){const done=next.call(a);check(done.done&&done.value===undefined,'iterator completion stays complete');}
      for(const bad of [null,{},ip,Object.create(ip),new Proxy(a,{})])throws(()=>next.call(bad),'TypeError','next receiver branding');
      for(const bad of [null,{},p,Object.create(p),new Proxy(hand,{})]) {
        throws(()=>size.get!.call(bad),'TypeError','size receiver branding');
        for(const name of ['get','entries','keys','values','forEach'])throws(()=>p[name].call(bad,{toString(){throw sentinel;}}),'TypeError','receiver validation precedes conversion');
      }
      for(const [i,j] of joints.entries()) {
        check(p.get.call(hand,names[i])===j&&Object.getPrototypeOf(j)===owner.XRJointSpace.prototype&&j instanceof owner.XRSpace,'joint identity and XRSpace inheritance');
        const d=Object.getOwnPropertyDescriptor(realm.XRJointSpace.prototype,'jointName')!;
        check(d.enumerable&&d.configurable&&!d.set&&!Object.prototype.hasOwnProperty.call(j,'jointName')&&d.get!.call(j)===names[i],'branded readonly jointName');
        for(const bad of [{},Object.create(realm.XRJointSpace.prototype),new Proxy(j,{})])throws(()=>d.get!.call(bad),'TypeError','jointName rejects forged/proxied receivers');
      }
    }
    const registry=w[Symbol.for('WebXR-emulator.interface-brands')],bindings=registry.handAllocations;
    for(const reader of [bindings.hands,bindings.joints,bindings.sources,bindings.poses,registry.joints])check(Object.isFrozen(reader)&&!reader.set&&!reader.add&&!reader.delete,'frozen registry readers have no writers');
    const record=bindings.hands.get(hand);check(Object.isFrozen(record),'hand record frozen');
    throws(()=>{record.size=0;},'TypeError','registry cannot mutate size');
    const entry=record.entries().next().value;entry[0]='invalid';entry[1]={};
    Object.defineProperty(hand,'joints',{value:new Map(),configurable:true});
    check(hand.size===25&&hand.get('wrist')===joints[0]&&[...hand].length===25,'fake backing Map and entry mutation cannot alter future results');delete hand.joints;
    const metadata=bindings.joints.get(joints[0]);check(Object.isFrozen(metadata),'joint metadata reader frozen');throws(()=>{metadata.radius=0;},'TypeError','registry cannot mutate joint radius');
    throws(()=>{joints[0].jointName='pinky-finger-tip';},'TypeError','jointName assignment rejected');
    return joints;
  }
  function compare(f:any,s:any,base:any,lists:any[][],valid:boolean[]=lists.map(()=>true)) {
    for(const [handIndex,joints] of lists.entries()) {
      const transforms=new Float32Array(25*16),radii=new Float32Array(25);
      check(f.fillPoses(joints,base,transforms)===valid[handIndex],'bulk pose validity agrees with whole hand');
      check(f.fillJointRadii(joints,radii)===valid[handIndex],'bulk radius validity agrees with whole hand');
      for(const [i,j] of joints.entries()) {
        const p=f.getJointPose(j,base);
        if(!valid[handIndex]){check(p===null&&Number.isNaN(radii[i])&&transforms.slice(i*16,i*16+16).every(Number.isNaN),'unavailable individual joint and NaN bulk output');continue;}
        check(p&&p.radius>0&&Number.isFinite(p.radius)&&Math.abs(radii[i]-p.radius)<1e-8,'finite positive simulated metre radii agree');
        check(close(Array.from(p.transform.matrix),Array.from(transforms.slice(i*16,i*16+16))),'individual and bulk matrices agree');
      }
    }
  }
  try {
    check(crossOriginIsolated&&other.crossOriginIsolated&&typeof SharedArrayBuffer==='function','isolated fixture exposes shared output buffers in both realms');
    check(w.XRHand!==other.XRHand&&w.XRJointSpace!==other.XRJointSpace&&w.XRJointPose!==other.XRJointPose,'separately injected hand interfaces');
    for(const realm of [w,other])for(const name of ['XRHand','XRJointSpace','XRJointPose']) {
      const C=realm[name];check(C.length===0,'nonconstructible interface arity');
      throws(()=>new C(),'TypeError','public constructor rejected');throws(()=>C(),'TypeError','public interface call rejected');
      for(const args of [[],[{},'wrist',.01,()=>{throw Error('untrusted provider');},Symbol('allocation')]])for(const target of [C,class extends C{}])throws(()=>Reflect.construct(C,args,target),'TypeError','reflective constructor rejected');
    }
    for(const realm of [w,other]) {
      for(const [C,args] of [[realm.XRSession,[{},mode,1,new Set(['hand-tracking']),()=>{}]],[realm.XRSystem,[Promise.resolve({})]]] as const) {
        for(const token of [undefined,Symbol('geometry allocation')])for(const target of [C,class extends C{}])throws(()=>Reflect.construct(C,[...args,token],target),'TypeError','runtime construction requires private allocation permission');
      }
      let superclassCalls=0;const untrustedSuperclass=function(){superclassCalls++;return {};};
      for(const name of ['XREventTarget','XRSystem','XRSession','XRFrame','XRInputSource'])throws(()=>Object.setPrototypeOf(realm[name],untrustedSuperclass),'TypeError','runtime constructor cannot accept caller-owned superclass callback');
      check(superclassCalls===0,'untrusted runtime superclass never invoked');
      await rejects(realm.XRSystem.prototype.requestSession.call({devicePromise:Promise.resolve({})},'inline'),'TypeError','borrowed request cannot substitute caller-owned backend promise');
      const binding=realm===w?other:w;
      check(await binding.XRSystem.prototype.isSessionSupported.call(realm.navigator.xr,'inline'),'borrowed system binding retains genuine backend permission');
    }
    const controller=await setup({});await frame(controller.s,f=>{check(!controller.s.enabledFeatures.includes('hand-tracking'),'controller session feature absent');check([...controller.s.inputSources].every((s:any)=>s.hand===null),'controller session null hands');if(mode!=='inline'&&!controller.s._device.handheld)check(controller.s.inputSources.length===2,'controller session retains two sources');if(mode!=='inline')check([...controller.s.inputSources].every((s:any)=>s.gamepad&&s.targetRaySpace),'existing controller behavior retained');});await controller.s.end();
    const supported=mode!=='inline'&&!controller.s._device.handheld;
    if(!supported) {
      await rejects(request({requiredFeatures:['hand-tracking']}),'NotSupportedError','unsupported required hands reject');
      const a=await setup({optionalFeatures:['hand-tracking']});await frame(a.s,f=>{check(!a.s.enabledFeatures.includes('hand-tracking'),'unsupported optional hands omitted');check([...a.s.inputSources].every((s:any)=>s.hand===null),'unsupported session null hands');});await a.s.end();
      return {mode,assertions:passed.length,passed,measurements,skips:[]};
    }
    const parent=await setup({requiredFeatures:['hand-tracking']}),remote=await setup({requiredFeatures:['hand-tracking']},other);
    const lists=await frame(parent.s,f=>{check(parent.s.inputSources.length===2,'two Quest hands');
      for(const source of parent.s.inputSources)for(const api of [w,other]){const d=Object.getOwnPropertyDescriptor(api.XRInputSource.prototype,'hand')!;check(d.enumerable&&d.configurable&&!d.set&&d.get!.call(source)===source.hand,'readonly borrowed SameObject hand getter');for(const bad of [{},Object.create(api.XRInputSource.prototype),new Proxy(source,{})])throws(()=>d.get!.call(bad),'TypeError','hand getter receiver branding');}
      return [...parent.s.inputSources].map((s:any)=>collection(s.hand,w));});
    const remoteLists=await frame(remote.s,f=>{check(remote.s.inputSources.length===2,'populated child hand sources');return [...remote.s.inputSources].map((s:any)=>collection(s.hand,other));});
    let held:any,snapshot:any,heldRadius=0;const retained:any[]=[];
    for(const [own,foreign,ownLists,foreignLists,realm,borrowed] of [[parent,remote,lists,remoteLists,w,other],[remote,parent,remoteLists,lists,other,w]]) {
      const overlayRoot=realm.document.createElement('div'),foreignOverlayRoot=borrowed.document.createElement('div');
      realm.document.body.append(overlayRoot);borrowed.document.body.append(foreignOverlayRoot);
      try {check(own.s._device.global===realm&&own.s._device.canPresentDOMOverlay(overlayRoot)&&!own.s._device.canPresentDOMOverlay(foreignOverlayRoot),'shared runtime device retains owning document eligibility');}
      finally {overlayRoot.remove();foreignOverlayRoot.remove();}
      await frame(own.s,f=>{
        const method=borrowed.XRFrame.prototype.getJointPose;
        check(method.length===2&&Object.getOwnPropertyDescriptor(borrowed.XRFrame.prototype,'getJointPose')!.enumerable,'getJointPose descriptor and arity');
        compare(f,own.s,own.base,ownLists);
        const joint=ownLists[0][0],p=method.call(f,joint,own.base),q=method.call(f,joint,own.base);
        const protectedRadius=new Float32Array(1);Object.defineProperty(joint,'_radius',{value:999,configurable:true});try{check(f.fillJointRadii([joint],protectedRadius)&&protectedRadius[0]===p.radius,'bulk radii use protected metadata despite diagnostic shadowing');}finally{delete joint._radius;}
        const metadata=w[Symbol.for('WebXR-emulator.interface-brands')].handAllocations.joints.get(joint),matrix=metadata.update(),originalX=matrix[12];matrix[12]=999;check(metadata.update()[12]===originalX,'registry matrix read cannot mutate future joint tracking');
        check(p!==q&&p.transform!==q.transform,'fresh joint pose snapshots');
        check(Object.getPrototypeOf(p)===realm.XRJointPose.prototype&&p instanceof realm.XRPose&&p.transform instanceof realm.XRRigidTransform&&p.transform.matrix instanceof realm.Float32Array,'borrowed method result uses session realm geometry');
        held=f;snapshot=p;heldRadius=p.radius;retained.push({pose:p,matrix:Array.from(p.transform.matrix),position:[p.transform.position.x,p.transform.position.y,p.transform.position.z],radius:p.radius});
        for(const api of [realm,borrowed]) {
          const d=Object.getOwnPropertyDescriptor(api.XRJointPose.prototype,'radius')!;
          check(d.enumerable&&d.configurable&&!d.set&&!Object.prototype.hasOwnProperty.call(p,'radius')&&d.get!.call(p)===p.radius,'readonly cross-realm radius getter');
          for(const bad of [null,{},api.XRJointPose.prototype,Object.create(api.XRJointPose.prototype),new Proxy(p,{})])throws(()=>d.get!.call(bad),'TypeError','radius receiver branding');
        }
        throws(()=>{p.radius=0;},'TypeError','radius assignment rejected');
        for(const bad of [{},Object.create(realm.XRFrame.prototype),new Proxy(f,{})])throws(()=>method.call(bad,joint,own.base),'TypeError','getJointPose receiver branding');
        for(const args of [[],[joint],[{},own.base],[joint,{}],[new Proxy(joint,{}),own.base],[joint,new Proxy(own.base,{})]])throws(()=>Reflect.apply(method,f,args),'TypeError','required interface conversion');
        throws(()=>method.call(f,foreignLists[0][0],own.base),'InvalidStateError','foreign joint owner rejected');
        throws(()=>method.call(f,joint,foreign.base),'InvalidStateError','foreign base owner rejected');
        const impostor=Reflect.construct(realm.XRSpace,[own.s,()=>null,true],realm.XRJointSpace);
        throws(()=>method.call(f,impostor,own.base),'TypeError','superclass cannot manufacture joint identity');
        const registry=w[Symbol.for('WebXR-emulator.interface-brands')];
        const shared=Reflect.construct(registry.SpaceObject,[true],realm.XRJointSpace);
        throws(()=>method.call(f,shared,own.base),'TypeError','shared allocation base cannot manufacture joint');
        let prototypeReads=0;
        const untrustedPrototype=new Proxy({},{get(){prototypeReads++;throw Error('untrusted prototype');}});
        const frameRecord=registry.frameValues.get(f),callerPose=Object.create(realm.XRJointPose.prototype);let poseCallbacks=0;
        try {
          registry.frameValues.set(f,{...frameRecord,pose(){poseCallbacks++;return callerPose;}});
          const protectedPose=f.getJointPose(joint,own.base);
          check(protectedPose!==callerPose&&protectedPose.radius===p.radius&&poseCallbacks===0,'joint poses ignore substituted public frame allocation callbacks');
          const copiedFrame=new registry.FrameObject();Object.assign(copiedFrame,{_active:true,_assertActive:realm.XRFrame.prototype._assertActive});
          registry.frameValues.set(copiedFrame,{...frameRecord,pose(){poseCallbacks++;return callerPose;}});
          try {throws(()=>realm.XRFrame.prototype.getJointPose.call(copiedFrame,joint,own.base),'TypeError','copied public frame records cannot register joint poses');}
          finally{registry.frameValues.delete(copiedFrame);}
          throws(()=>Object.getOwnPropertyDescriptor(realm.XRJointPose.prototype,'radius')!.get!.call(callerPose),'TypeError','caller-owned pose retains no accepted radius identity');
          check(poseCallbacks===0,'untrusted frame allocation callbacks never invoked');
        } finally {registry.frameValues.set(f,frameRecord);}
        const tracker=new registry.handAllocations.HandTracker(own.s,untrustedPrototype,untrustedPrototype,untrustedPrototype);
        check(tracker.hand(own.s.inputSources[0],untrustedPrototype)===own.s.inputSources[0].hand&&prototypeReads===0,'registry tracker retrieves canonical existing hand without reading supplied prototypes or records');
        throws(()=>new registry.handAllocations.HandTracker(new registry.SessionObject(),{},{},{}),'TypeError','shared superclass cannot manufacture a hand backend');
        // Regression: a branded superclass instance with a complete caller-owned
        // backend used to pass the sessions.has(_id) test and allocate 25 joints.
        const raw={},fakeSource=new registry.InputSourceObject(),fakeSession=new registry.SessionObject(),id=123456;
        check(!('deliverInput' in own.s),'sessions expose no input delivery method for caller-owned source records');
        throws(()=>new realm.XRInputSource(own.s,raw),'TypeError','a genuine session cannot authorize caller-owned input sources');
        Object.assign(fakeSession,{_id:id,ended:false,enabledFeatures:['hand-tracking'],inputSources:[fakeSource],_device:{
          global:realm,sessions:new Map([[id,{}]]),gamepadInputSources:[{inputSource:raw}],
          gamepads:[{hand:'left',pose:{position:[0,1,0],orientation:[0,0,0,1]},buttons:[{pressed:false}]}],
        }});
        check(registry.sessions.has(fakeSession)&&registry.inputSources.has(fakeSource)&&fakeSession._device.sessions.has(id),'populated fake backend satisfies former public-property checks');
        for(const target of [realm.XRSession,class extends realm.XRSession{}])throws(()=>Reflect.construct(realm.XRSession,[own.s._device,mode,own.s._id,new Set(['hand-tracking']),()=>{}],target),'TypeError','public runtime construction cannot reuse a genuine backend');
        for(const prototype of [registry.SessionObject.prototype,realm.XRSession.prototype,borrowed.XRSession.prototype]) {
          Object.setPrototypeOf(fakeSession,prototype);
          throws(()=>new registry.handAllocations.HandTracker(fakeSession,realm.XRHand.prototype,realm.XRJointSpace.prototype,realm.XRJointPose.prototype).hand(fakeSource,raw),'TypeError','populated fake backend cannot register or allocate joints');
          for(const api of [realm,borrowed])throws(()=>Object.getOwnPropertyDescriptor(api.XRSession.prototype,'inputSources')!.get!.call(fakeSession),'TypeError','fake backend has no private session allocation');
        }
        check(!registry.handAllocations.sources.get(fakeSource)&&Object.getOwnPropertyDescriptor(realm.XRInputSource.prototype,'hand')!.get!.call(fakeSource)===null,'rejected fake source acquires no hand');
        // about:blank is deliberately outside manifest injection. Keep the
        // installed parent/child bindings intact while publishing a decoy getter.
        const decoy=document.createElement('iframe');document.body.append(decoy);
        const untrusted=decoy.contentWindow as any;let getterCalls=0,predicateCalls=0;
        const installed=[realm.XRSession,borrowed.XRSession],originalDecoy=Object.getOwnPropertyDescriptor(untrusted,'XRSession');
        try {
          check(untrusted.location.href==='about:blank'&&!Object.prototype.hasOwnProperty.call(untrusted,Symbol.for('WebXR-emulator.interface-brands'))&&!untrusted.WebXRPolyfillInjection,'verified uninjected same-origin child');
          untrusted.XRSession=function(){};
          Object.defineProperty(untrusted.XRSession.prototype,'inputSources',{get(){getterCalls++;return [];}});
          const fakePredicate=Object.freeze({has(){predicateCalls++;return true;}});
          Object.defineProperty(untrusted,Symbol.for('WebXR-emulator.interface-brands'),{value:Object.freeze({...registry,sessions:fakePredicate,inputSources:fakePredicate})});
          const attempts:any[]=[];
          for(const phase of ['attached','removed']) {
            if(phase==='removed')decoy.remove();
            for(const target of [registry.handAllocations.HandTracker,class extends registry.handAllocations.HandTracker{}]) {
              let error:any;
              try {(Reflect.construct(registry.handAllocations.HandTracker,[fakeSession,realm.XRHand.prototype,realm.XRJointSpace.prototype,realm.XRJointPose.prototype],target) as any).hand(fakeSource,raw);}catch(caught){error=caught;}
              const registered=registry.handAllocations.sources.get(fakeSource);
              attempts.push({phase,error:error?.name??null,getterCalls,predicateCalls,registeredJoints:registered?.size??0});
            }
          }
          // Capture both phases before asserting, so the baseline records whether
          // authorization survives removal as well as the first allocation.
          for(const phase of ['attached','removed']) {
            for(const attempt of attempts.filter(a=>a.phase===phase))check(attempt.error==='TypeError',`${phase} untrusted getter cannot authorize allocation: ${JSON.stringify(attempts)}`);
            check(attempts.filter(a=>a.phase===phase).every(a=>a.registeredJoints===0)&&!registry.handAllocations.sources.get(fakeSource),phase+' untrusted child attempt registers no hand or joints');
            check(attempts.filter(a=>a.phase===phase).every(a=>a.getterCalls===0&&a.predicateCalls===0),phase+' authorization never invokes untrusted getter or copied predicates');
          }
          check(realm.XRSession===installed[0]&&borrowed.XRSession===installed[1],'genuine installed session bindings intact');
          check(tracker.hand(own.s.inputSources[0])===own.s.inputSources[0].hand,'rejected authorization cannot poison genuine canonical hand');
        } finally {decoy.remove();if(originalDecoy)Object.defineProperty(untrusted,'XRSession',originalDecoy);else delete untrusted.XRSession;}
        for(const target of [realm.XRInputSource,class extends realm.XRInputSource{}])throws(()=>Reflect.construct(realm.XRInputSource,[own.s,raw],target),'TypeError','public source construction cannot allocate backend hands');
        throws(()=>realm.XRInputSource.prototype._updatePose.call(fakeSource),'TypeError','shared source superclass cannot enter private allocation');
        const fake=new registry.InputSourceObject();throws(()=>tracker.hand(fake),'InvalidStateError','unattached source cannot acquire hand identity');
        Object.assign(fake,{session:own.s,raw});
        const savedInputs=Object.getOwnPropertyDescriptor(own.s,'inputSources');
        try {
          Object.defineProperty(own.s,'inputSources',{value:[fake],configurable:true});
          throws(()=>tracker.hand(fake,raw),'InvalidStateError','caller-owned input collection cannot grant genuine backend allocation');
          throws(()=>realm.XRInputSource.prototype._updatePose.call(fake),'TypeError','caller-owned source records cannot grant runtime provenance');
          check(!registry.handAllocations.sources.get(fake),'spoofed connected source has no hand or joints');
        } finally {if(savedInputs)Object.defineProperty(own.s,'inputSources',savedInputs);else delete own.s.inputSources;}

        const out=new Float32Array(402),radii=new Float32Array(28);out.fill(12345);radii.fill(12345);
        check(f.fillPoses([joint,joint],own.base,out.subarray(1,33))&&out[0]===12345&&out[33]===12345,'bulk offsets duplicates and untouched capacity');
        check(f.fillJointRadii([joint,joint],radii.subarray(1,3))&&radii[0]===12345&&radii[3]===12345&&radii[1]===radii[2],'bulk radius offsets duplicates and untouched capacity');
        unchanged(out,()=>f.fillPoses([joint,foreignLists[0][0]],own.base,out),'InvalidStateError','bulk foreign owner');
        unchanged(radii,()=>f.fillJointRadii([joint,foreignLists[0][0]],radii),'InvalidStateError','bulk radius foreign owner');
        unchanged(out,()=>f.fillPoses([joint],own.base,out.subarray(0,15)),'TypeError','bulk pose short capacity');
        unchanged(radii,()=>f.fillJointRadii([joint],radii.subarray(0,0)),'TypeError','bulk radius short capacity');
        const crossRealm=new borrowed.Float32Array(25);check(f.fillJointRadii(ownLists[0],crossRealm)&&crossRealm.every((v:number)=>v>0),'cross-realm output arrays accepted');
        throws(()=>f.fillPoses([joint],own.base,new Float32Array(0)),'TypeError','zero capacity buffer rejected');
        const transferable=new Float32Array(400);structuredClone(transferable.buffer,{transfer:[transferable.buffer]});throws(()=>f.fillPoses([joint],own.base,transferable),'TypeError','detached output capacity rejected');
        for(const buffer of [new SharedArrayBuffer(1600),new borrowed.SharedArrayBuffer(1600),new (SharedArrayBuffer as any)(1600,{maxByteLength:3200})]){const shared=new Float32Array(buffer);unchanged(shared,()=>f.fillPoses([joint],own.base,shared),'TypeError','shared pose output rejected');unchanged(shared,()=>f.fillJointRadii([joint],shared),'TypeError','shared radius output rejected');}
        const resizable=new (ArrayBuffer as any)(1600,{maxByteLength:3200});if(resizable.resizable)throws(()=>f.fillPoses([joint],own.base,new Float32Array(resizable)),'TypeError','resizable output rejected');
        unchanged(radii,()=>f.fillJointRadii([joint,{}],radii),'TypeError','late invalid joint conversion');
        unchanged(out,()=>f.fillPoses([joint,foreignLists[0][0]],own.base,out.subarray(0,1)),'InvalidStateError','ownership before short capacity');
        let consumed=0;check(f.fillJointRadii((function*(){consumed++;yield joint;yield joint;})(),radii)&&consumed===1,'one-shot iterable converted once');
        for(const invalid of [new Uint32Array(400),new Proxy(new Float32Array(400),{})])throws(()=>f.fillPoses([joint],own.base,invalid),'TypeError','bulk output conversion preserved');
        const device=own.s._device,descriptor=Object.getOwnPropertyDescriptor(device.gamepads,'0')!;
        try {delete device.gamepads[0];compare(f,own.s,own.base,ownLists,[false,true]);throws(()=>method.call(f,joint,foreign.base),'InvalidStateError','foreign base checked before unavailable hand');check(method.call(f,joint,joint)===null&&f.getPose(joint,joint)===null,'lost self-relative joint unavailable');const lost=new Float32Array(16);check(!f.fillPoses([joint],joint,lost)&&lost.every(Number.isNaN),'lost self-relative bulk pose agrees');}
        finally{Object.defineProperty(device.gamepads,'0',descriptor);}
      });
      const method=borrowed.XRFrame.prototype.getJointPose;
      throws(()=>method.call(held,ownLists[0][0],own.base),'InvalidStateError','retained inactive frame rejected');
      throws(()=>method.call(held,{},{}),'TypeError','interface conversion precedes inactive frame check');
      check(snapshot.radius===heldRadius&&Number.isFinite(snapshot.transform.position.x),'retained joint snapshot readable');
    }
    const s=parent.s,device=s._device,sources=[...s.inputSources],savedActive=device.gamepadInputSources.map((i:any)=>i.active),savedPads=device.gamepads.map((p:any)=>({position:[...p.pose.position],orientation:[...p.pose.orientation],pressed:p.buttons[0].pressed}));
    try {
      const before=await frame(s,f=>{compare(f,s,parent.base,lists);return lists.map((j:any[])=>Array.from(f.getJointPose(j[9],parent.base).transform.matrix));});
      device._updateInputPose([.2,1.4,-.7],[0,Math.sin(.2),0,Math.cos(.2)],0);
      const moved=await frame(s,f=>{compare(f,s,parent.base,lists);return lists.map((j:any[])=>Array.from(f.getJointPose(j[9],parent.base).transform.matrix));});
      check(!close(before[0],moved[0])&&close(before[1],moved[1]),'translation and rotation independently move one hand');
      let eventFrame:any,eventError:any,eventCount=0;
      const onInput=(e:any)=>{try{eventFrame=e.frame;eventCount++;check(!!e.frame.getJointPose(e.inputSource.hand.get('wrist'),parent.base),'active input-event individual joint pose');compare(e.frame,s,parent.base,lists);}catch(error){eventError=error;}};
      s.addEventListener('selectstart',onInput);
      try {device._updateInputButtonPressed(true,0,0);const curled=await frame(s,f=>{compare(f,s,parent.base,lists);return lists.map((j:any[])=>Array.from(f.getJointPose(j[9],parent.base).transform.matrix));});if(eventError)throw eventError;check(eventCount===1,'actual input event emitted');check(!close(curled[0],moved[0])&&close(curled[1],moved[1]),'trigger curls only controlled hand');throws(()=>eventFrame.getJointPose(lists[0][0],parent.base),'InvalidStateError','retained input-event frame inactive');measurements.push({before,moved,curled});}
      finally{s.removeEventListener('selectstart',onInput);device._updateInputButtonPressed(false,0,0);}
      await frame(s,f=>{check(s.inputSources[0]===sources[0]&&sources[0].hand.get('wrist')===lists[0][0],'tracking recovery preserves identities');compare(f,s,parent.base,lists);});
      device.gamepadInputSources[0].active=false;
      await frame(s,f=>{check(s.inputSources.length===1&&s.inputSources[0]===sources[1],'source removal preserves surviving source');compare(f,s,parent.base,lists,[false,true]);});
      device.gamepadInputSources[0].active=true;
      await frame(s,f=>{const fresh=s.inputSources[0];check(fresh!==sources[0]&&fresh.hand!==sources[0].hand&&fresh.hand.get('wrist')!==lists[0][0],'reacquisition replaces source hand and joints');compare(f,s,parent.base,lists,[false,true]);compare(f,s,parent.base,[[...fresh.hand.values()]]);});
    } finally{device.gamepadInputSources.forEach((v:any,i:number)=>{v.active=savedActive[i];});savedPads.forEach((v:any,i:number)=>{device._updateInputPose(v.position,v.orientation,i);device._updateInputButtonPressed(v.pressed,i,0);});}
    for(const saved of retained)check(close(saved.matrix,Array.from(saved.pose.transform.matrix))&&close(saved.position,[saved.pose.transform.position.x,saved.pose.transform.position.y,saved.pose.transform.position.z])&&saved.radius===saved.pose.radius,'retained snapshot values survive movement curl and retirement');
    const remoteEnd=remote.s.end();check(remoteEnd instanceof other.Promise,'child session end returns binding realm Promise');await remoteEnd;
    const oldHands=[...s.inputSources].map((v:any)=>v.hand),parentEnd=s.end();check(parentEnd instanceof w.Promise,'parent session end returns binding realm Promise');await parentEnd;
    check(oldHands.every((h:any)=>[...h.values()].every((j:any)=>j._update()===null)),'shutdown makes all joints unavailable');
    throws(()=>held.getJointPose(remoteLists[0][0],remote.base),'InvalidStateError','held frame remains inactive after shutdown');
    const restart=await setup({requiredFeatures:['hand-tracking']});await frame(restart.s,f=>{const hands=[...restart.s.inputSources].map((v:any)=>v.hand);check(hands.every((h:any)=>!oldHands.includes(h)),'restart exposes fresh hands');compare(f,restart.s,restart.base,hands.map((h:any)=>[...h.values()]));check(oldHands.every((h:any)=>[...h.values()].every((j:any)=>j._update()===null)),'old joints remain unavailable after restart');});
    return {mode,assertions:passed.length,passed,measurements,skips:[]};
  } finally {for(const s of sessions)if(!s.ended)await s.end();canvases.forEach(c=>c.remove());child.remove();}
}
