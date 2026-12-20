import {Euler, Quaternion} from 'three';
import type {Pose} from '../types/contracts';
import {readCommand} from '../types/session-bridge';
import {SessionBridge} from './session-bridge';

function element<T extends HTMLElement = HTMLElement>(id: string) {
  return document.getElementById(id) as T;
}

function show(id: string, text: string) {
  const node = element(id);
  if (node.textContent !== text) node.textContent = text;
}

function components(pose: Pose) {
  const {x, y, z} = new Euler().setFromQuaternion(new Quaternion().fromArray(pose.quaternion));
  return [...Array.from(pose.position), x, y, z];
}

export function sessionControls(tabId: number, setButtons: (buttons: number) => void, onProfileChange: () => void) {
  const frames = element<HTMLSelectElement>('frameSelect');
  const target = element<HTMLSelectElement>('poseTarget');
  const inspector = element<HTMLDetailsElement>('inspector');
  const radios = document.querySelectorAll<HTMLInputElement>('input[type=radio]');
  const axes = ['X', 'Y', 'Z', 'RX', 'RY', 'RZ'].map((axis, i) => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'number';
    input.step = 'any';
    input.required = true;
    input.id = 'pose' + axis;
    label.append(axis + (i < 3 ? ' (m)' : ' (rad)'), input);
    element('axes').append(label);
    return input;
  });
  let draft = false;
  let displayed: string | SessionBridge['idleProfile'];
  const sessions = new SessionBridge(tabId, update);

  function update() {
    const live = sessions.current;
    const phone = live?.handheld ?? false;
    frames.disabled = sessions.rediscovering;
    target.disabled = sessions.rediscovering;
    element<HTMLButtonElement>('exitButton').disabled = !live;
    element<HTMLButtonElement>('inspect').disabled = !live;
    element<HTMLFieldSetElement>('trackedInputs').disabled = !live || phone;
    element<HTMLFieldSetElement>('handheld').disabled = !live || !phone;
    element<HTMLButtonElement>('applyPose').disabled = !live;
    element<HTMLButtonElement>('resetSelected').disabled = !live;
    // Keep the draft editable and focused until its document answers.
    if (sessions.rediscovering) {
      show('sessionStatus', 'Reconnecting…');
      return;
    }
    const ids = sessions.activeFrames;
    // A live session keeps its editor across updates. When it disappears,
    // the top-level idle snapshot may already have arrived during discovery.
    const identity = live ? sessions.frameId + '/' + sessions.documentId + '/' + live.sessionId : sessions.idleProfile;
    if (identity !== displayed) {
      const focused = document.activeElement;
      if (focused instanceof HTMLInputElement && axes.includes(focused)) focused.blur();
      draft = false;
      target.value = 'device';
      displayed = identity;
      if (live) configure(live.handheld, live.mode === 'immersive-ar');
      if (identity) onProfileChange();
    }
    const choose = ids.length > 0 && sessions.frameId === undefined;
    const options = ids.map(String);
    if (choose) options.unshift('');
    if (Array.from(frames.options, o => o.value).join() !== options.join()) {
      frames.replaceChildren(...options.map(id => new Option(id === '0' ? 'Top' : id || 'Select frame', id)));
    }
    frames.value = String(sessions.frameId ?? '');
    element('frameLabel').hidden = !choose && ids.length < 2;
    element<HTMLFieldSetElement>('poseFields').disabled = !live;
    const handheld = live?.handheld ? live : undefined;
    const scene = handheld?.view === 'scene';
    const move = handheld?.deviceTool === 'move';
    const description = scene ? 'Scene · ' + handheld.sceneTool : 'Device · ' + (move ? 'Move device' : 'Touch');
    show('sessionStatus', live ? live.mode + (handheld ? ' · ' + description : '') :
      choose ? 'Select an active frame' : sessions.connected ? 'No immersive session' : 'Disconnected');
    element('sceneTools').hidden = !scene;
    element<HTMLFieldSetElement>('sceneTools').disabled = !scene;
    element('deviceTools').hidden = scene;
    element<HTMLFieldSetElement>('deviceTools').disabled = scene;
    for (const radio of radios) {
      const selected = radio.name === 'view' ? handheld?.view :
        radio.name === 'device-tool' ? handheld?.deviceTool : handheld?.sceneTool;
      radio.checked = radio.value === selected;
    }
    show('modeHelp', !live ? 'Start a session in the inspected page. Profile and mode changes end it.' :
      !phone ? 'Toggle select or squeeze to hold and release.' :
      scene ? 'Drag to orbit, right-drag to pan, wheel to zoom. Right-click the phone to touch.' :
      move ? 'Drag to turn, Shift-drag to slide, wheel for depth. Focus preview for arrows, WASD and Q/E. Shift slows movement.' :
      'Click or drag in the image. Focus preview for shortcuts, arrows and Space to touch.');
    if (!draft) {
      const pose = target.value === 'observer' ? handheld?.observer : live?.device;
      const values = pose && components(pose);
      axes.forEach((input, i) => {
        input.setCustomValidity('');
        const next = values ? String(values[i]) : '';
        if (input.value !== next) input.value = next;
      });
    }
    const info = live?.diagnostics;
    show('hall', 'Hall · ' + (info?.hall ?? 'waiting for AR'));
    const sensing = info?.features.filter(name => ['hit-test', 'plane-detection', 'mesh-detection',
      'depth-sensing', 'light-estimation', 'anchors'].includes(name));
    show('sensing', 'Sensing · ' + (sensing?.join(', ') || 'none enabled'));
    show('frameInfo', info ? 'Frame ' + sessions.frameId + ' · Session ' + live!.sessionId + ' · XR frame ' + info.frame : '');
    show('features', info ? 'Features · ' + info.features.join(', ') : '');
    show('inputInfo', info ? 'Active inputs · ' + info.inputs + (phone ? ' screen' :
      info.features.includes('hand-tracking') ? ' hands' : ' controllers') : '');
    setButtons(info?.buttons ?? 0);
    if (live && inspector.open) {
      const describe = (label: string, pose: Pose) => {
        const values = components(pose).map(n => n.toFixed(3));
        return label + ' · ' + values.slice(0, 3).join(' ') + ' m · ' + values.slice(3).join(' ') + ' rad';
      };
      const poses = live.handheld ? [describe('Phone', live.device), describe('Observer', live.observer)] :
        [describe('Headset', live.device), ...live.controllers.map((pose, i) => describe(i ? 'Left' : 'Right', pose))];
      show('livePoses', poses.join('\n'));
    } else show('livePoses', '');
  }

  frames.onchange = () => sessions.select(Number(frames.value));
  for (const radio of radios) radio.onchange = () => {
    const command = readCommand({kind: radio.name, view: radio.value, tool: radio.value});
    if (command) sessions.send(command);
    update();
  };
  const poseTarget = () => target.value === 'observer' ? 'observer' : 'device';
  target.onchange = () => { draft = false; update(); };
  for (const input of axes) input.oninput = () => { draft = true; axes[0].setCustomValidity(''); };
  element('poseForm').onsubmit = event => {
    event.preventDefault();
    if (!sessions.current) return;
    const [x, y, z, rx, ry, rz] = axes.map(input => input.valueAsNumber);
    const pose = {position: [x, y, z], quaternion: new Quaternion().setFromEuler(new Euler(rx, ry, rz)).toArray()};
    if (sessions.send({kind: 'pose', target: poseTarget(), pose})) draft = false;
    else {
      axes[0].setCustomValidity('Enter a finite pose within range.');
      axes[0].reportValidity();
    }
  };
  element('resetSelected').onclick = () => {
    draft = false;
    sessions.send({kind: 'reset', target: poseTarget()});
  };
  element('exitButton').onclick = () => sessions.send({kind: 'end-session'});
  element('inspect').onclick = () => sessions.send({kind: 'inspect'});
  inspector.ontoggle = () => { if (inspector.open) sessions.send({kind: 'inspect'}); };

  function configure(phone: boolean, ar: boolean) {
    element('environment').hidden = !ar;
    element('layoutLabel').hidden = !phone;
    element('handheld').hidden = !phone;
    element('questModeLabel').hidden = phone;
    element('stereoEffectLabel').hidden = phone;
    element('trackedInputs').hidden = phone;
    element('haptics').hidden = phone;
    target.options[0].text = phone ? 'Phone' : 'Headset';
    target.options[1].hidden = !phone;
    target.options[1].disabled = !phone;
  }
  return {sessions, configure};
}
