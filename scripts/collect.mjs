// 경매 데이터 자동 수집 — GitHub Actions가 매일 실행해요.
//  1) 법원경매(대법원 법원경매정보) 부동산 물건  ※ 공식 API가 아니라 사이트 내부 데이터 주소를 써요. 사이트가 바뀌면 멈출 수 있어요.
//  2) 온비드(캠코 공매) 부동산·차량 물건 + 입찰결과  ※ 공공데이터포털 공식 API
//  3) 법원경매 낙찰 추정: 어제 있던 물건이 매각기일이 지나 사라지면 '매각'으로 보고 그때 최저가율을 기록
//  4) 카카오 로컬 API로 주소 → 좌표
// 필요한 비밀값: DATA_GO_KR_KEY(공공데이터포털 인증키), KAKAO_REST_KEY(카카오 REST API 키)
import fs from 'node:fs/promises';
import path from 'node:path';

const OUT = path.resolve(process.env.DATA_DIR || 'data');
const KEY = process.env.DATA_GO_KR_KEY || '';
const KAKAO = process.env.KAKAO_REST_KEY || '';
const SKIP_COURT = process.env.SKIP_COURT === '1';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const kstNow = () => new Date(Date.now() + 9 * 3600e3);
const ymd = d => d.toISOString().slice(0, 10).replace(/-/g, '');
const iso = s => { s = String(s ?? '').replace(/[^0-9]/g, ''); return s.length >= 8 && !s.startsWith('2999') ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : ''; };
const num = v => +String(v ?? '').replace(/[^0-9.]/g, '') || 0;
const TODAY = kstNow().toISOString().slice(0, 10);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const errors = [];
const debug = {};

async function readJson(f, def) { try { return JSON.parse(await fs.readFile(path.join(OUT, f), 'utf8')); } catch { return def; } }
async function writeJson(f, v) { const p = path.join(OUT, f); await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, JSON.stringify(v)); }
async function pool(jobs, n, fn) { const q = [...jobs]; await Promise.all(Array.from({ length: n }, async () => { while (q.length) await fn(q.shift()); })); }

// ---------- 공통: 지역·용도 정리
const SIDO = { 서울: '서울', 서울특별시: '서울', 부산: '부산', 부산광역시: '부산', 대구: '대구', 대구광역시: '대구', 인천: '인천', 인천광역시: '인천', 광주: '광주', 광주광역시: '광주', 대전: '대전', 대전광역시: '대전', 울산: '울산', 울산광역시: '울산', 세종: '세종', 세종특별자치시: '세종', 경기: '경기', 경기도: '경기', 강원: '강원', 강원도: '강원', 강원특별자치도: '강원', 충북: '충북', 충청북도: '충북', 충남: '충남', 충청남도: '충남', 전북: '전북', 전라북도: '전북', 전북특별자치도: '전북', 전남: '전남', 전라남도: '전남', 경북: '경북', 경상북도: '경북', 경남: '경남', 경상남도: '경남', 제주: '제주', 제주도: '제주', 제주특별자치도: '제주' };
const sidoOf = (s, addr) => SIDO[(s || '').trim()] || SIDO[(addr || '').trim().split(/\s+/)[0]] || '';
function cls(u) {
  u = u || '';
  if (/아파트/.test(u)) return '아파트';
  if (/오피스텔/.test(u)) return '오피스텔';
  if (/다세대|연립|빌라|도시형/.test(u)) return '빌라';
  if (/단독|다가구|주택/.test(u)) return '주택';
  if (/상가|근린|점포|사무|업무|공장|창고|숙박|건물|판매|의료|교육|종교/.test(u)) return '상가·건물';
  if (/토지|대지|임야|전답|^전$|^답$|과수|잡종|농지|도로|목장|구거|하천|묘지/.test(u)) return '토지';
  return '기타';
}

// ---------- 1) 법원경매 (부동산)
const CA = 'https://www.courtauction.go.kr';
const CA_PAGE = `${CA}/pgj/index.on?w2xPath=%2Fpgj%2Fui%2Fpgj100%2FPGJ151F00.xml`;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
let caCookie = '';
async function caSession() {
  const r = await fetch(CA_PAGE, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
  const list = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [r.headers.get('set-cookie') || ''];
  caCookie = list.map(c => c.split(';')[0]).filter(Boolean).join('; ');
}
function caPayload(page, from, to) {
  const blank = k => Object.fromEntries(k.split(' ').map(x => [x, '']));
  return {
    dma_pageInfo: { pageNo: page, pageSize: 40, bfPageNo: '', startRowNo: '', totalCnt: '', totalYn: 'Y', groupTotalCount: '' },
    dma_srchGdsDtlSrchInfo: {
      ...blank('rletDspslSpcCondCd rprsAdongSdCd rprsAdongSggCd rprsAdongEmdCd rdnmSdCd rdnmSggCd rdnmNo mvprpDspslPlcAdongSdCd mvprpDspslPlcAdongSggCd mvprpDspslPlcAdongEmdCd rdDspslPlcAdongSdCd rdDspslPlcAdongSggCd rdDspslPlcAdongEmdCd cortOfcCd jdbnCd execrOfcDvsCd lclDspslGdsLstUsgCd mclDspslGdsLstUsgCd sclDspslGdsLstUsgCd cortAuctnMbrsId aeeEvlAmtMin aeeEvlAmtMax lwsDspslPrcRateMin lwsDspslPrcRateMax flbdNcntMin flbdNcntMax objctArDtsMin objctArDtsMax mvprpArtclKndCd mvprpArtclNm mvprpAtchmPlcTypCd lafjOrderBy csNo dspslDxdyYmd fstDspslHm scndDspslHm thrdDspslHm fothDspslHm dspslPlcNm lwsDspslPrcMin lwsDspslPrcMax grbxTypCd gdsVendNm fuelKndCd carMdyrMax carMdyrMin carMdlNm sideDvsCd'),
      bidDvsCd: '000331', mvprpRletDvsCd: '00031R', cortAuctnSrchCondCd: '0004601', notifyLoc: 'on', pgmId: 'PGJ151F01', cortStDvs: '2', statNum: 1, bidBgngYmd: from, bidEndYmd: to,
    },
  };
}
async function caPage(page, from, to) {
  for (let k = 0; k < 4; k++) {
    try {
      if (!caCookie || k > 0) await caSession();
      const r = await fetch(`${CA}/pgj/pgjsearch/searchControllerMain.on`, {
        method: 'POST', signal: AbortSignal.timeout(45000),
        headers: { 'User-Agent': UA, Referer: CA_PAGE, Accept: 'application/json', 'Content-Type': 'application/json;charset=UTF-8', submissionid: 'mf_wfm_mainFrame_sbm_selectGdsDtlSrch', 'sc-userid': 'NONUSER', Cookie: caCookie },
        body: JSON.stringify(caPayload(page, from, to)),
      });
      if (r.status === 403 || r.status === 429) throw Object.assign(new Error(`차단 신호 HTTP ${r.status}`), { stop: true });
      const j = await r.json();
      if (j.status !== 200) throw new Error('status ' + j.status);
      return j.data || {};
    } catch (e) { if (e.stop || k === 3) throw e; await sleep(2500 * (k + 1)); }
  }
}
function caItem(r) {
  const addr = (r.printSt || '').replace(/\s+/g, ' ').trim();
  const use = r.dspslUsgNm || '';
  const ap = num(r.gamevalAmt), min = num(r.minmaePrice);
  const area = String(r.pjbBuldList || '').replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
  return {
    id: 'C' + (r.docid || `${r.boCd}${r.saNo}${r.mokmulSer}`), src: 'c', no: r.srnSaNo || '', org: r.jiwonNm || '', dept: r.jpDeptNm || '', tel: r.tel || '',
    addr, sido: sidoOf(r.hjguSido, addr), sgg: r.hjguSigu || '', emd: r.hjguDong || '', use, cls: cls(use),
    ap, min, rate: ap ? Math.round(min / ap * 100) : num(r.notifyMinmaePriceRate1), fail: num(r.yuchalCnt),
    date: iso(r.maeGiil), time: String(r.maeHh1 || '').replace(/^(\d\d)(\d\d)$/, '$1:$2'), place: r.maePlace || '', area, note: (r.mulBigo || '').replace(/\s+/g, ' ').trim().slice(0, 300),
    c: { cortOfcCd: r.boCd || '', saNo: r.saNo || '', seq: r.mokmulSer || '' },
  };
}
async function collectCourt() {
  const now = kstNow(), from = ymd(now), to = ymd(new Date(now.getTime() + 30 * 864e5));
  const first = await caPage(1, from, to);
  const total = +(first.dma_pageInfo?.totalCnt || 0), pages = Math.ceil(total / 40);
  debug.courtSample = (first.dlt_srchResult || []).slice(0, 2);
  log(`법원경매 ${total}건 (${pages}페이지)`);
  const rows = [...(first.dlt_srchResult || [])]; let failed = 0;
  await pool(Array.from({ length: Math.max(0, pages - 1) }, (_, i) => i + 2), 3, async p => {
    try { rows.push(...((await caPage(p, from, to)).dlt_srchResult || [])); } catch (e) { failed++; if (e.stop) throw e; }
    await sleep(300);
  });
  const map = new Map(); for (const r of rows) { const it = caItem(r); if (it.sido) map.set(it.id, it); }
  log(`법원경매 수집 ${map.size}건, 실패 페이지 ${failed}`);
  return { items: [...map.values()], complete: failed === 0 && rows.length >= total * 0.97, total };
}

// ---------- 1-1) 법원경매 매각결과 (실제 낙찰가) — 최근 2주쯤 결과가 나와요. 매일 받아 쌓아요.
async function collectCourtResults() {
  const call = async page => {
    for (let k = 0; k < 4; k++) {
      try {
        if (!caCookie || k > 0) await caSession();
        const r = await fetch(`${CA}/pgj/pgjsearch/selectDspslSchdRsltSrch.on`, {
          method: 'POST', signal: AbortSignal.timeout(45000),
          headers: { 'User-Agent': UA, Referer: `${CA}/pgj/index.on?w2xPath=/pgj/ui/pgj100/PGJ158M00.xml`, Accept: 'application/json', 'Content-Type': 'application/json;charset=UTF-8', submissionid: 'mf_wfm_mainFrame_sbm_selectDspslRsltSrch', 'SC-Userid': 'SYSTEM', Cookie: caCookie },
          body: JSON.stringify({
            dma_pageInfo: { pageNo: page, pageSize: 40, bfPageNo: '', startRowNo: '', totalCnt: '', totalYn: 'Y', groupTotalCount: '' },
            dma_srchGdsDtlSrchInfo: { statNum: '3', pgmId: 'PGJ158M01', cortStDvs: '2', cortOfcCd: '', jdbnCd: '', csNo: '', rprsAdongSdCd: '', rprsAdongSggCd: '', rprsAdongEmdCd: '', rdnmSdCd: '', rdnmSggCd: '', rdnmNo: '', auctnGdsStatCd: '', lclDspslGdsLstUsgCd: '', mclDspslGdsLstUsgCd: '', sclDspslGdsLstUsgCd: '', dspslAmtMin: '', dspslAmtMax: '', aeeEvlAmtMin: '', aeeEvlAmtMax: '', flbdNcntMin: '', flbdNcntMax: '', lafjOrderBy: '' },
          }),
        });
        if (r.status === 403 || r.status === 429) throw Object.assign(new Error(`차단 신호 HTTP ${r.status}`), { stop: true });
        const j = await r.json(); if (j.status !== 200) throw new Error('status ' + j.status);
        return j.data || {};
      } catch (e) { if (e.stop || k === 3) throw e; await sleep(2500 * (k + 1)); }
    }
  };
  const first = await call(1); const total = +(first.dma_pageInfo?.totalCnt || 0), pages = Math.ceil(total / 40);
  debug.courtResultSample = (first.dlt_srchResult || []).slice(0, 1);
  const rows = [...(first.dlt_srchResult || [])];
  await pool(Array.from({ length: Math.max(0, pages - 1) }, (_, i) => i + 2), 3, async p => { try { rows.push(...((await call(p)).dlt_srchResult || [])); } catch (e) { if (e.stop) throw e; } await sleep(300); });
  const out = [], seenG = new Set();
  for (const r of rows) {
    const win = num(r.maeAmt); if (r.mulStatcd !== '04' || !win) continue;      // 04 = 매각
    const g = r.groupmaemulser || r.docid; if (seenG.has(g)) continue; seenG.add(g);  // 일괄매각은 한 번만
    const addr = (r.printSt || '').replace(/\s+/g, ' ').trim(), use = r.dspslUsgNm || '';
    out.push({ kind: 're', src: 'c', no: r.srnSaNo || '', org: r.jiwonNm || '', name: addr, addr, sido: sidoOf(r.hjguSido, addr), sgg: r.hjguSigu || '', emd: r.hjguDong || '', cls: cls(use), use,
      ap: num(r.gamevalAmt), min: num(r.minmaePrice), win, fail: num(r.yuchalCnt), date: iso(r.maeGiil), note: (r.mulBigo || '').replace(/\s+/g, ' ').trim().slice(0, 200), area: String(r.pjbBuldList || '').replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) });
  }
  log(`법원경매 매각결과 ${rows.length}건 중 매각 ${out.length}건`);
  return out;
}

// ---------- 2) 온비드 (공식 API)
const OB = 'https://apis.data.go.kr/B010003';
async function ob(svc, op, params) {
  const q = new URLSearchParams({ resultType: 'json', pageNo: '1', numOfRows: '1000', ...params });
  const url = `${OB}/${svc}/${op}?serviceKey=${encodeURIComponent(decodeURIComponent(KEY))}&${q}`;
  for (let k = 0; k < 4; k++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(60000) }); const t = await r.text();
      if (/SERVICE_KEY_IS_NOT_REGISTERED|SERVICE_ACCESS_DENIED|PERMISSION_DENIED/.test(t)) throw Object.assign(new Error(`${svc}: 활용신청이 안 됐거나 인증키 오류`), { stop: true });
      if (/LIMITED_NUMBER_OF_SERVICE_REQUESTS/.test(t)) throw Object.assign(new Error(`${svc}: 일일 호출 한도 초과`), { stop: true });
      const j = JSON.parse(t); const h = j.header || j.response?.header || {}; const b = j.body || j.response?.body || {};
      if (h.resultCode === '03') return { items: [], total: 0 };
      if (h.resultCode && h.resultCode !== '00') throw Object.assign(new Error(`${svc} ${h.resultCode} ${h.resultMsg}`), { stop: true, code: h.resultCode });
      let it = b.items || []; if (!Array.isArray(it)) it = it.item || []; if (!Array.isArray(it)) it = [it];
      return { items: it, total: +b.totalCount || 0 };
    } catch (e) { if (e.stop || k === 3) throw e; await sleep(3000 * (k + 1)); }
  }
}
async function obAll(svc, op, params, max = 60) {
  const all = []; let total = 0;
  for (let p = 1; p <= max; p++) {
    const r = await ob(svc, op, { ...params, pageNo: String(p) }); if (p === 1) total = r.total;
    all.push(...r.items); if (!r.items.length || all.length >= total) break; await sleep(250);
  }
  return all;
}
const pick = (o, ...ks) => { for (const k of ks) if (o[k] != null && o[k] !== '') return o[k]; return ''; };
function obBase(o) {
  const ap = num(o.apslEvlAmt), min = num(o.lowstBidPrcIndctCont) || num(o.frstBidPrc);
  const rt = o.apslPrcCtrsLowstBidRto != null && o.apslPrcCtrsLowstBidRto !== '' ? Math.round(+o.apslPrcCtrsLowstBidRto) : (ap ? Math.round(min / ap * 100) : 0);
  return {
    src: 'o', no: String(o.cltrMngNo || ''), org: pick(o, 'orgNm', 'rqstOrgNm') || '캠코 온비드',
    ap, min, rate: rt, fail: num(o.usbdNft), start: iso(o.cltrBidBgngDt), date: iso(o.cltrBidEndDt),
    way: [o.dspsMthodNm, o.bidMthodNm].filter(Boolean).join(' · '), note: o.prptDivNm || '',
    o: { cltrMngNo: o.cltrMngNo, pbctCdtnNo: o.pbctCdtnNo, onbidCltrno: o.onbidCltrno, onbidPbancNo: o.onbidPbancNo },
  };
}
function obRe(o) {
  const name = (o.onbidCltrNm || '').trim(); const addr = name || [o.lctnSdnm, o.lctnSggnm, o.lctnEmdNm].filter(Boolean).join(' ');
  const use = pick(o, 'cltrUsgSclsCtgrNm', 'cltrUsgMclsCtgrNm', 'cltrUsgLclsCtgrNm');
  return { id: `O${o.cltrMngNo}-${o.pbctCdtnNo}`, ...obBase(o), addr, sido: sidoOf(o.lctnSdnm, addr), sgg: (o.lctnSggnm || '').trim(), emd: (o.lctnEmdNm || '').trim(), use, cls: cls(use) };
}
function obCar(o) {
  const name = (o.onbidCltrNm || '').trim();
  return {
    id: `V${o.cltrMngNo}-${o.pbctCdtnNo}`, ...obBase(o), name, use: '자동차',
    yr: String(o.yrmdl || '').slice(0, 4), km: num(o.drvDstc), fuel: o.fuelCont || '', tm: o.pnsNm || '', plate: o.vhrnoCont || '', img: o.thnlImgUrlAdr || '',
    loc: [o.lctnSdnm, o.lctnSggnm, o.lctnEmdNm].filter(Boolean).join(' '), sido: sidoOf(o.lctnSdnm),
  };
}
function dedupe(items) { // 같은 물건의 여러 공매조건 중 가장 빠른 마감·가장 낮은 최저가 하나만
  const m = new Map();
  for (const it of items) { const k = it.no || it.id, c = m.get(k); if (!c || (it.date && (!c.date || it.date < c.date)) || (it.date === c.date && it.min && it.min < c.min)) m.set(k, it); }
  return [...m.values()];
}
async function collectOnbid() {
  const out = { re: [], car: [], results: [] };
  if (!KEY) { errors.push('DATA_GO_KR_KEY 비밀값이 없어 온비드는 건너뛰었어요'); return out; }
  // 재산유형: 넓게 먼저 시도하고, 안 되면 기존 두 가지(0007·0005)로
  const WIDE = '0001,0002,0003,0004,0005,0006,0007,0008,0009,0010', NARROW = '0007,0005';
  async function listAll(svc, op) {
    try { const a = await obAll(svc, op, { prptDivCd: WIDE, pvctTrgtYn: 'N' }); if (a.length) return a; } catch (e) { if (/활용신청|한도/.test(e.message)) throw e; debug[svc + 'Wide'] = e.message; }
    return obAll(svc, op, { prptDivCd: NARROW, pvctTrgtYn: 'N' });
  }
  try { const raw = await listAll('OnbidRlstListSrvc2', 'getRlstCltrList2'); debug.onbidReSample = raw.slice(0, 2); out.re = dedupe(raw.map(obRe).filter(x => x.sido)); log(`온비드 부동산 ${out.re.length}건`); }
  catch (e) { errors.push('온비드 부동산: ' + e.message); }
  try { const raw = await listAll('OnbidCarListSrvc2', 'getCarCltrList2'); debug.onbidCarSample = raw.slice(0, 2); out.car = dedupe(raw.map(obCar)); log(`온비드 차량 ${out.car.length}건`); }
  catch (e) { errors.push('온비드 차량: ' + e.message); }
  // 입찰결과: 최근 90일. 물건유형 0001=부동산, 0002·0003=동산(자동차 포함) — 대분류 이름으로 다시 걸러요.
  const now = kstNow(), s = ymd(new Date(now.getTime() - 90 * 864e5)), e = ymd(new Date(now.getTime() - 864e5));
  debug.resultTries = [];
  const seenR = new Set();
  for (const cltrTypeCd of ['0001', '0002', '0003']) {
    let raw = [];
    for (const prpt of [WIDE, NARROW]) {
      try { raw = await obAll('OnbidCltrBidRsltListSrvc2', 'getCltrBidRsltList2', { cltrTypeCd, prptDivCd: prpt, opbdDtStart: s, opbdDtEnd: e, numOfRows: '5000' }, 20); break; }
      catch (err) { debug.resultTries.push({ cltrTypeCd, prpt, error: err.message }); if (/활용신청|한도/.test(err.message)) { errors.push('온비드 입찰결과: ' + err.message); break; } }
    }
    debug.resultTries.push({ cltrTypeCd, n: raw.length, cats: [...new Set(raw.map(o => o.cltrUsgLclsCtgrNm))].slice(0, 10) });
    for (const o of raw) {
      const big = o.cltrUsgLclsCtgrNm || '';
      const kind = big === '부동산' ? 're' : big === '자동차' ? 'car' : '';
      if (!kind || o.dspsMthodNm !== '매각') continue;                       // 임대·기타 동산은 빼요
      if (!(o.pbctStatCd === '0010' || String(o.pbctStatNm).includes('낙찰'))) continue;
      const win = num(o.scfbAmt); if (!win) continue;
      const k = `${o.cltrMngNo}|${o.cltrOpbdDt}`; if (seenR.has(k)) continue; seenR.add(k);
      const ap = num(o.apslEvlAmt), min = num(o.lowstBidPrcIndctCont);
      const name = (o.onbidCltrNm || '').trim(), use = pick(o, 'cltrUsgSclsCtgrNm', 'cltrUsgMclsCtgrNm');
      const rAp = +o.apslPrcCtrsScfbPrcRto || 0, rMin = +o.lowstBidCtrsScfbPrcRto || 0;
      out.results.push({ kind, src: 'o', no: String(o.cltrMngNo || ''), name: kind === 'car' ? (name || [o.cltrMkrNm, o.carMdlNm].filter(Boolean).join(' ')) : name, sido: sidoOf('', name), cls: kind === 'car' ? '자동차' : cls(use), use, ap, min, win, rAp, rMin, bd: num(o.vldBddrNope), date: iso(o.cltrOpbdDt), yr: String(o.yrmdl || '').slice(0, 4), fail: num(o.usbdNft), ...(kind === 're' ? { addr: name } : {}) });
    }
  }
  log(`온비드 낙찰결과 ${out.results.length}건`);
  return out;
}

// ---------- 3) 법원경매 낙찰 관측 (어제 ↔ 오늘 비교)
function observe(prev, curr, obs) {
  const cur = new Map(curr.map(x => [x.id, x])); let sold = 0, gone = 0;
  for (const p of prev) {
    if (cur.has(p.id)) continue;
    if (p.date && p.date <= TODAY) { obs.push({ kind: 're', src: 'c', no: p.no, org: p.org, name: p.addr, sido: p.sido, cls: p.cls, use: p.use, ap: p.ap, min: p.min, rate: p.rate, fail: p.fail, date: p.date, lat: p.lat, lng: p.lng }); sold++; }
    else gone++;
  }
  log(`법원경매 매각 추정 ${sold}건, 취하·변경 추정 ${gone}건`);
}

// ---------- 4) 좌표 (카카오 로컬)
function cleanAddr(a) {
  return a.replace(/\(.*?\)/g, ' ').replace(/,.*$/, '').replace(/\s(제?\s?[\dA-Z-]+동\s?)?(제?\s?지?하?\d+층)?\s?(제?\s?[\dA-Z]+-?\d*호).*$/, '').replace(/\s+외\s?\d+.*$/, '').replace(/\s+/g, ' ').trim();
}
async function geocode(items, cache) {
  if (!KAKAO) { errors.push('KAKAO_REST_KEY 비밀값이 없어 좌표를 못 붙였어요'); return; }
  const need = [...new Set(items.filter(x => x.addr && !cache[cleanAddr(x.addr)]).map(x => cleanAddr(x.addr)))].filter(Boolean);
  log(`좌표 변환 필요 ${need.length}건`); let ok = 0;
  await pool(need, 6, async q => {
    for (const ep of ['address', 'keyword']) {
      try {
        const r = await fetch(`https://dapi.kakao.com/v2/local/search/${ep}.json?query=${encodeURIComponent(q)}&size=1`, { headers: { Authorization: `KakaoAK ${KAKAO}` }, signal: AbortSignal.timeout(15000) });
        if (r.status === 401 || r.status === 403) throw new Error('카카오 키 오류 ' + r.status);
        const d = (await r.json()).documents?.[0]; if (d) { cache[q] = [+(+d.y).toFixed(6), +(+d.x).toFixed(6)]; ok++; return; }
      } catch (e) { if (/키 오류/.test(e.message)) { errors.push(e.message); need.length = 0; return; } }
    }
    cache[q] = 0;
  });
  log(`좌표 변환 성공 ${ok}건`);
}


// ---------- 4-1) 아파트 실거래 시세 붙이기 (세종 앱 데이터: 세종·대전·청주·서울)
const MKT_BASE = process.env.MKT_BASE || 'https://raw.githubusercontent.com/monaro9824/sejong-apt/data/data/';
const MKT_CODES = ['36110', '30110', '30140', '30170', '30200', '30230', '43111', '43112', '43113', '43114', '11110', '11140', '11170', '11200', '11215', '11230', '11260', '11290', '11305', '11320', '11350', '11380', '11410', '11440', '11470', '11500', '11530', '11545', '11560', '11590', '11620', '11650', '11680', '11710', '11740'];
const normName = s => String(s || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/e-?편한/g, '이편한').replace(/아파트|apt|단지|\s|제|[,·-]/g, '').trim();
function distM(a, b, c, d) { const R = 6371e3, r = Math.PI / 180, x = (d - b) * r * Math.cos((a + c) / 2 * r), y = (c - a) * r; return Math.hypot(x, y) * R; }
function med(a) { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
async function attachMarket(items) {
  const targets = items.filter(it => (it.cls === '아파트' || /아파트/.test(it.use)) && it.lat && ['세종', '대전', '충북', '서울'].includes(it.sido));
  if (!targets.length) return;
  let geo; try { geo = await (await fetch(MKT_BASE + 'geo.json', { signal: AbortSignal.timeout(60000) })).json(); } catch (e) { errors.push('실거래 위치 자료를 못 받았어요'); return; }
  const cxs = []; // {name, lat, lng, t:[[area, price, ymd, floor]], r:[[area, deposit, ymd]]}
  for (const code of MKT_CODES) {
    let d; try { d = await (await fetch(MKT_BASE + code + '.json', { signal: AbortSignal.timeout(60000) })).json(); } catch { continue; }
    const base = cxs.length;
    d.cx.forEach(c => { const g = geo[`${code}|${c[0]}`]; cxs.push({ name: c[1], umd: c[2], by: c[3], lng: g ? g[0] : 0, lat: g ? g[1] : 0, t: [], r: [] }); });
    for (const [ym, v] of Object.entries(d.m || {})) {
      for (const x of v.t || []) cxs[base + x[0]]?.t.push([x[1], x[2] * 1e4, `${ym.slice(0, 4)}-${ym.slice(4)}-${String(x[3]).padStart(2, '0')}`, x[4]]);
      for (const x of v.r || []) if (!x[3]) cxs[base + x[0]]?.r.push([x[1], x[2] * 1e4, `${ym.slice(0, 4)}-${ym.slice(4)}-${String(x[4]).padStart(2, '0')}`]);
    }
  }
  const grid = new Map(), key = (la, ln) => `${Math.round(la * 200)}|${Math.round(ln * 200)}`;
  cxs.forEach((c, i) => { if (c.lat) { const k = key(c.lat, c.lng); (grid.get(k) || grid.set(k, []).get(k)).push(i); } });
  const since = m => { const d = kstNow(); d.setUTCMonth(d.getUTCMonth() - m); return d.toISOString().slice(0, 10); };
  let hit = 0;
  for (const it of targets) {
    const want = normName((it.addr.match(/\(([^)]*)\)\s*$/) || [])[1] || '').split(',').pop();
    const full = normName(it.addr.replace(/\(([^)]*)\)/g, ' $1 ').replace(/\d+동\s*\d+층.*$/, ''));
    let best = null, bestScore = 1e9;
    const gla = Math.round(it.lat * 200), gln = Math.round(it.lng * 200);
    for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) for (const i of grid.get(`${gla + a}|${gln + b}`) || []) {
      const c = cxs[i], dm = distM(it.lat, it.lng, c.lat, c.lng), n = normName(c.name);
      const nameOk = n.length >= 2 && ((want && (want.includes(n) || n.includes(want))) || full.includes(n));
      const sc = nameOk ? dm * 0.2 : dm;
      if ((nameOk ? dm < 800 : dm < 50) && sc < bestScore) { bestScore = sc; best = { c, dm, nameOk }; }
    }
    if (!best) continue;
    const c = best.c;
    const areas = String(it.area || '').match(/(\d+(?:\.\d+)?)\s*㎡/g)?.map(x => parseFloat(x)) || [];
    const area = areas.find(a => a >= 15 && a <= 250) || 0;
    const near = a => area ? Math.abs(a - area) <= Math.max(3, area * 0.05) : true;
    let t = c.t.filter(x => near(x[0]) && x[2] >= since(6)); if (t.length < 2) t = c.t.filter(x => near(x[0]) && x[2] >= since(12));
    let r = c.r.filter(x => near(x[0]) && x[2] >= since(6)); if (r.length < 2) r = c.r.filter(x => near(x[0]) && x[2] >= since(12));
    const last = [...c.t.filter(x => near(x[0]))].sort((x, y) => y[2].localeCompare(x[2]))[0];
    if (!t.length && !last) continue;
    it.mkt = { apt: c.name, by: c.by, dm: Math.round(best.dm), sure: !!best.nameOk, area, n: t.length, med: Math.round(med(t.map(x => x[1]))), last: last ? [last[1], last[2], last[3]] : null, jn: r.length, jmed: Math.round(med(r.map(x => x[1]))) };
    hit++;
  }
  log(`실거래 시세 연결 ${hit}/${targets.length}건`);
}

// ---------- 5) 통계 (응찰금액 추천용)
function q(arr, p) { const a = [...arr].sort((x, y) => x - y); if (!a.length) return 0; const i = (a.length - 1) * p, lo = Math.floor(i); return +(a[lo] + (a[Math.min(lo + 1, a.length - 1)] - a[lo]) * (i - lo)).toFixed(4); }
const ageB = yr => { const a = +TODAY.slice(0, 4) - +yr; return !+yr ? '?' : a <= 3 ? '0-3' : a <= 7 ? '4-7' : a <= 12 ? '8-12' : '13+'; };
const vsApOf = r => r.win && r.ap ? r.win / r.ap : r.rAp ? r.rAp / 100 : 0;
const vsMinOf = r => r.win && r.min ? r.win / r.min : r.rMin ? r.rMin / 100 : 0;
const mktOf = r => r.mkt && r.mkt.sure && r.mkt.area ? (r.mkt.med || r.mkt.last?.[0] || 0) : 0;
function buildStats(obs) {
  const g = {}, bd = {}; const add = (k, v) => { if (v > 0 && v < 5) (g[k] ||= []).push(v); }; const addB = (k, v) => { if (v > 0) (bd[k] ||= []).push(v); };
  for (const r of obs) {
    if (!r.win) continue; // 실제 낙찰가가 있는 기록만 써요
    const vsAp = vsApOf(r), vsMin = vsMinOf(r);
    if (r.kind === 'car') { add(`car|ap|${ageB(r.yr)}`, vsAp); add('car|ap|*', vsAp); add('car|min|*', vsMin); addB('car', r.bd); continue; }
    add(`${r.src}|ap|${r.sido}|${r.cls}`, vsAp); add(`${r.src}|ap|*|${r.cls}`, vsAp); add(`${r.src}|ap|${r.sido}|*`, vsAp);
    add(`${r.src}|min|*|${r.cls}`, vsMin); add(`${r.src}|min|${r.sido}|${r.cls}`, vsMin); add(`${r.src}|min|*|*`, vsMin);
    const mp = mktOf(r); if (mp) { add(`mkt|${r.sido}|${r.cls}`, r.win / mp); add(`mkt|*|${r.cls}`, r.win / mp); }
    addB(`${r.src}|${r.sido}|${r.cls}`, r.bd); addB(`${r.src}|*|${r.cls}`, r.bd);
  }
  const out = Object.fromEntries(Object.entries(g).map(([k, v]) => [k, { n: v.length, p25: q(v, .25), p50: q(v, .5), p75: q(v, .75) }]));
  for (const [k, v] of Object.entries(bd)) out['bd|' + k] = { n: v.length, p50: q(v, .5), mean: +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1) };
  return out;
}
// 검증: 예전 70% 기록으로 웃돈 비율을 정하고, 최근 30% 낙찰에 그 금액으로 응찰했다면 이겼을 비율
function backtest(obs) {
  const out = {}; const groups = {};
  for (const r of obs) if (r.win && r.min) (groups[r.kind === 'car' ? '자동차' : `${r.src}|${r.cls}`] ||= []).push(r);
  for (const [k, arr] of Object.entries(groups)) {
    if (arr.length < 40) continue;
    arr.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    const cut = Math.floor(arr.length * 0.7), train = arr.slice(0, cut).map(vsMinOf).filter(v => v > 0 && v < 5), test = arr.slice(cut);
    const P = [q(train, .25), q(train, .5), q(train, .75)];
    out[k] = { n: test.length, from: test[0].date, hit: P.map(p => Math.round(test.filter(r => r.min * p >= r.win).length / test.length * 100)) };
  }
  return out;
}

// ---------- 실행
await fs.mkdir(OUT, { recursive: true });
const prevMeta = await readJson('meta.json', { sidos: [] });
const prevCourt = []; for (const s of prevMeta.sidos || []) prevCourt.push(...(await readJson(`re/${s}.json`, [])).filter(x => x.src === 'c'));
const geo = await readJson('geocache.json', {});
let obs = (await readJson('obs.json', [])).filter(r => r.src === 'c' || 'rAp' in r); // 첫 실행 때 잘못 섞인 공매 결과는 버려요

let court = { items: [], complete: false, total: 0 };
if (!SKIP_COURT) { try { court = await collectCourt(); } catch (e) { errors.push('법원경매: ' + e.message); log('법원경매 실패', e.message); } }
// 법원경매가 실패하면 어제 자료를 그대로 둬요(앱이 비지 않게)
const courtItems = court.items.length ? court.items : prevCourt;
let courtResults = [];
if (!SKIP_COURT) { try { courtResults = await collectCourtResults(); } catch (e) { errors.push('법원 매각결과: ' + e.message); } }
obs = obs.filter(r => r.win); // 예전 '사라짐으로 추정한' 기록은 실제 낙찰가가 생겨서 버려요

const onbid = await collectOnbid();
const prevCar = await readJson('car.json', []), prevObRe = [];
for (const s of prevMeta.sidos || []) prevObRe.push(...(await readJson(`re/${s}.json`, [])).filter(x => x.src === 'o'));
const obReAll = onbid.re.length ? onbid.re : prevObRe, cars = onbid.car.length ? onbid.car : prevCar;

const re = [...courtItems, ...obReAll];
await geocode(re, geo);
for (const it of re) { const g = geo[cleanAddr(it.addr)]; if (g) [it.lat, it.lng] = g; }
try { await attachMarket(re); } catch (e) { errors.push('실거래 연결: ' + e.message); }

// 낙찰 기록: 공매 결과는 번호+날짜로 중복 제거, 1년 지난 기록은 정리
const yearAgo = new Date(kstNow().getTime() - 365 * 864e5).toISOString().slice(0, 10);
const seen = new Set(); obs = [...courtResults, ...onbid.results, ...obs].filter(r => { const k = `${r.src}|${r.no}|${r.date}|${r.win}`; if (seen.has(k) || (r.date && r.date < yearAgo)) return false; seen.add(k); return true; });
// 낙찰 기록에도 좌표·실거래 시세를 붙여요(비슷한 사례 찾기·시세 대비 낙찰가율)
const obsRe = obs.filter(r => r.kind === 're' && r.addr);
await geocode(obsRe.filter(r => !r.lat && r.date >= new Date(kstNow().getTime() - 180 * 864e5).toISOString().slice(0, 10)), geo);
for (const r of obsRe) { const g = geo[cleanAddr(r.addr)]; if (g) [r.lat, r.lng] = g; }
try { await attachMarket(obsRe.filter(r => !r.mkt)); } catch (e) { errors.push('낙찰 실거래 연결: ' + e.message); }

const bySido = {}; for (const it of re) (bySido[it.sido] ||= []).push(it);
for (const [s, arr] of Object.entries(bySido)) { arr.sort((a, b) => (a.date || '9').localeCompare(b.date || '9')); await writeJson(`re/${s}.json`, arr); }
cars.sort((a, b) => (a.date || '9').localeCompare(b.date || '9'));
await writeJson('car.json', cars);
await writeJson('obs.json', obs);
const recent = [...obs].filter(r => r.win).sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 600);
await writeJson('results.json', { stats: buildStats(obs), backtest: backtest(obs), recent });
// 지역별 최근 180일 낙찰 사례(상세 화면 '비슷한 낙찰 사례'용)
const halfYear = new Date(kstNow().getTime() - 180 * 864e5).toISOString().slice(0, 10), comps = {};
for (const r of obs) if (r.kind === 're' && r.win && r.sido && r.date >= halfYear) (comps[r.sido] ||= []).push({ src: r.src, no: r.no, name: r.name, cls: r.cls, use: r.use, ap: r.ap, min: r.min, win: r.win, fail: r.fail, bd: r.bd, date: r.date, lat: r.lat, lng: r.lng, area: r.area, sgg: r.sgg, emd: r.emd, note: r.note || undefined, apt: r.mkt?.sure ? r.mkt.apt : undefined, mp: mktOf(r) || undefined });
for (const [k, v] of Object.entries(comps)) await writeJson(`comps/${k}.json`, v.sort((a, b) => b.date.localeCompare(a.date)));
await writeJson('geocache.json', geo);
const meta = {
  updatedAt: kstNow().toISOString().slice(0, 16).replace('T', ' '), sidos: Object.keys(bySido).sort(),
  counts: { court: courtItems.length, courtFresh: court.items.length > 0, onbidRe: obReAll.length, car: cars.length, results: obs.length, bySido: Object.fromEntries(Object.entries(bySido).map(([k, v]) => [k, v.length])) },
  errors,
};
await writeJson('meta.json', meta);
await writeJson('_debug.json', debug);
log('완료', JSON.stringify(meta.counts), errors.length ? '오류: ' + errors.join(' / ') : '');
