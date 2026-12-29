// 以平板相機掃描商品 QR Code；相機不能用時可輸入標籤上的 8 碼代碼。
import { h, openDialog } from './ui.js';

/** 從掃描內容取出商品代碼；只接受本系統的網址或 8 碼代碼。 */
export function parseCode(text) {
  const t = text.trim();
  const m = /^(?:https?:\/\/\S+(?:\/r\/|[?&]r=))?([0-9A-HJKMNP-TV-Z]{8})$/i.exec(t);
  return m ? m[1].toUpperCase() : null;
}

const CAMERA_ERROR = {
  NotAllowedError: '相機權限被關閉。請在瀏覽器的網站設定允許相機，或輸入標籤上的代碼。',
  NotFoundError: '這台裝置找不到相機，請輸入標籤上的代碼。',
  NotReadableError: '相機正被其他程式使用，關閉後再試，或輸入標籤上的代碼。',
};

export function scan(onCode) {
  let stream;
  let stopped = false;
  const video = h('video', { muted: true, playsInline: true });
  const hint = h('p.scan-hint', { role: 'status' }, '正在開啟相機…');
  const input = h('input', { id: 'code', autocomplete: 'off', autocapitalize: 'characters', maxLength: 8, spellcheck: false });
  const finish = (code) => { if (stopped) return; d.close(); onCode(code); };

  const d = openDialog('掃描商品 QR Code', h('div.scanner', null,
    h('div.viewfinder', null, video), hint,
    h('form.code-entry', {
      onsubmit: (ev) => {
        ev.preventDefault();
        const code = parseCode(input.value);
        if (code) finish(code);
        else hint.textContent = '代碼是 8 個英文字母或數字，請再看一次標籤。';
      },
    }, h('label', { htmlFor: 'code' }, '或輸入標籤上的代碼'), input, h('button', null, '查詢'))),
  { onclose: () => { stopped = true; stream?.getTracks().forEach((t) => t.stop()); } });

  (async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      hint.textContent = '目前的連線不能使用相機（需要 HTTPS），請輸入標籤上的代碼。';
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'environment', width: { ideal: 1280 } } });
      if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
      video.srcObject = stream;
      await video.play();
    } catch (e) {
      hint.textContent = CAMERA_ERROR[e.name] ?? '相機無法開啟，請輸入標籤上的代碼。';
      return;
    }
    hint.textContent = '把 QR Code 放進框內';
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const tick = () => {
      if (stopped) return;
      if (video.videoWidth) {
        const k = Math.min(1, 640 / video.videoWidth);
        canvas.width = Math.round(video.videoWidth * k);
        canvas.height = Math.round(video.videoHeight * k);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const found = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
        if (found?.data) {
          const code = parseCode(found.data);
          if (code) return finish(code);
          hint.textContent = '這不是商店的 QR Code，請掃描商品標籤。';
        }
      }
      setTimeout(tick, 120);
    };
    tick();
  })();
}
