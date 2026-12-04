import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/600.css';
import '../shared/ui/base.css';
import './landing.css';

import QRCode from 'qrcode';
import { icon } from '../shared/icons';
import { $ } from '../shared/ui/dom';
import { StaticNoise } from '../shared/ui/visuals';

const ghostlightUrl = new URL('ghostlight.html', location.href).href;

$('#app').innerHTML = `
<div class="l-wrap">
  <nav class="l-nav">
    <span>${icon('Radio', 18)} DEAD AIR</span>
    <a href="https://github.com/Koshorajay/dead-air">Source on GitHub</a>
  </nav>

  <header class="l-hero">
    <div>
      <h1 class="l-title">DEAD<br/><span>AIR</span></h1>
      <p class="l-tag">When the cell towers go silent, the air still speaks.</p>
      <p class="l-sub">DEAD AIR turns an emergency map into about 20 seconds of modem sound. Any radio station, loudspeaker or phone can carry it. Any phone decodes it through its microphone, in its own language. No internet. No signal.</p>
      <div class="l-ctas">
        <a class="btn btn-primary" href="station.html">${icon('Radio', 20)} Open the Station</a>
        <a class="btn" href="ghostlight.html">${icon('Mic', 20)} Open Ghostlight</a>
      </div>
    </div>
    <div class="l-scope" aria-hidden="true"><canvas id="static"></canvas><div class="rings"></div><div class="sweep"></div></div>
  </header>

  <section class="l-section">
    <h2>How it works</h2>
    <div class="steps">
      <div class="step"><span class="n">01 · STATION</span><h3>${icon('Megaphone', 22)} Compose</h3>
        <p>Pick a live alert or a drill. Mark the danger zone and shelters. Choose phrases. Each one is a 2-byte code, not text.</p></div>
      <div class="step"><span class="n">02 · SEAL &amp; SEND</span><h3>${icon('ShieldCheck', 22)} Broadcast</h3>
        <p>The bulletin is signed by the agency (Ed25519) and played as modem tones. A radio, a megaphone, or a phone speaker can carry it.</p></div>
      <div class="step"><span class="n">03 · GHOSTLIGHT</span><h3>${icon('Navigation', 22)} Act</h3>
        <p>The phone hears it, checks the seal, and says what to do in your language. It tells you if you are in the danger zone and points a flame to the nearest shelter.</p></div>
    </div>
  </section>

  <section class="l-section">
    <h2>Try it in 30 seconds</h2>
    <div class="try">
      <ol>
        <li>Scan the code to open <b>Ghostlight</b> on your phone, then tap <b>Start listening</b>.</li>
        <li>Open the <a href="station.html">Station</a> on a laptop and press <b>GO ON AIR</b>.</li>
        <li>Hold the phone near the laptop speaker. Watch the candles light up.</li>
        <li>No second device? In Ghostlight, tap <b>Practice broadcast</b>.</li>
      </ol>
      <div class="qr"><div id="qr"></div><p>Ghostlight · works offline after one visit</p></div>
    </div>
  </section>

  <section class="l-section">
    <h2>Why radio</h2>
    <div class="facts">
      <div class="fact"><b>313</b><span>government internet shutdowns in 2025, a new record</span><small>Access Now, KeepItOn report</small></div>
      <div class="fact"><b>Days</b><span>without cell service in western North Carolina after Hurricane Helene. Local radio became the lifeline.</span><small>NBC News, Axios (2024)</small></div>
      <div class="fact"><b>8</b><span>languages from one broadcast. Phrases travel as codes, the way the FCC's multilingual alert templates do.</span><small>FCC multilingual WEA rules (2025)</small></div>
    </div>
  </section>

  <footer class="l-foot">
    <p>Built for Kiroween 2026 · MIT licensed · Data over sound by <a href="https://github.com/ggerganov/ggwave">ggwave</a> · Map data © OpenStreetMap contributors · Icons by Lucide</p>
  </footer>
</div>`;

void QRCode.toString(ghostlightUrl, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' }).then((svg) => ($('#qr').innerHTML = svg));
new StaticNoise($('#static') as HTMLCanvasElement, 0.12).start();
