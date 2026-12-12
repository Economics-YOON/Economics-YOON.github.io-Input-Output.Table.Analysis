/**
 * 한국은행 2023 산업연관표(연장표) 경제파급효과 분석 플랫폼 - 프론트엔드 컨트롤러
 * 기존 worker.js 메시지 규격(flat / payload 중첩 모두 호환) 및 DOM ID 100% 호환
 */

(() => {
  'use strict';

  // ---------------------------------------------------------------------------
  // 상태 관리
  // ---------------------------------------------------------------------------
  const state = {
    worker: null,
    engineReady: false,
    sheets: [],
    currentSheet: '',
    sectors: [],
    filteredSectors: [],
    lastSimResult: null,
    currentFileName: ''
  };

  // ---------------------------------------------------------------------------
  // DOM 캐시 (기존 ID 100% 유지)
  // ---------------------------------------------------------------------------
  const dom = {
    engineStatus: document.getElementById('engine-status'),
    btnTheme: document.getElementById('btn-theme'),
    presetSelect: document.getElementById('preset-select'),
    btnLoadPreset: document.getElementById('btn-load-preset'),
    fileUpload: document.getElementById('file-upload'),
    controlFilterPanel: document.getElementById('control-filter-panel'),
    sheetSelect: document.getElementById('sheet-select'),
    sheetInfoBox: document.getElementById('sheet-info-box'),
    sectorSearch: document.getElementById('sector-search'),
    searchMeta: document.getElementById('search-meta'),
    controlSimPanel: document.getElementById('control-sim-panel'),
    simSector: document.getElementById('sim-sector'),
    simAmount: document.getElementById('sim-amount'),
    btnRunSim: document.getElementById('btn-run-sim'),
    welcomeBox: document.getElementById('welcome-box'),
    kpiSection: document.getElementById('kpi-section'),
    chartSection: document.getElementById('chart-section'),
    linkageCanvas: document.getElementById('linkage-canvas'),
    impactCanvas: document.getElementById('impact-canvas'),
    impactCaption: document.getElementById('impact-caption'),
    simResultCard: document.getElementById('sim-result-card'),
    simResultTitle: document.getElementById('sim-result-title'),
    simKpiStrip: document.getElementById('sim-kpi-strip'),
    simTbody: document.getElementById('sim-tbody'),
    btnExportSim: document.getElementById('btn-export-sim'),
    sectorTableCard: document.getElementById('sector-table-card'),
    sectorTbody: document.getElementById('sector-tbody'),
    btnExportSectors: document.getElementById('btn-export-sectors'),
    detailModal: document.getElementById('detail-modal'),
    modalTitle: document.getElementById('modal-title'),
    modalBody: document.getElementById('modal-body'),
    btnCloseModal: document.getElementById('btn-close-modal')
  };

  // ---------------------------------------------------------------------------
  // 유틸리티 함수
  // ---------------------------------------------------------------------------
  function setEngineStatus(type, message) {
    dom.engineStatus.className = `status-badge status-${type}`;
    const textEl = dom.engineStatus.querySelector('.status-text');
    if (textEl) {
      textEl.textContent = message;
    } else {
      dom.engineStatus.textContent = message;
    }
  }

  function fmtNum(val, digits = 3) {
    const n = Number(val);
    if (!Number.isFinite(n)) return '-';
    return n.toLocaleString('ko-KR', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits
    });
  }

  function fmtAmount(val, digits = 2) {
    const n = Number(val);
    if (!Number.isFinite(n)) return '-';
    return n.toLocaleString('ko-KR', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits
    });
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // 워커 응답 객체에서 중첩(payload / data / result)을 평탄화해 병합
  function unwrapMessage(msg) {
    if (!msg || typeof msg !== 'object') return {};
    return {
      ...msg,
      ...(typeof msg.data === 'object' && msg.data !== null ? msg.data : {}),
      ...(typeof msg.payload === 'object' && msg.payload !== null ? msg.payload : {}),
      ...(typeof msg.result === 'object' && msg.result !== null ? msg.result : {})
    };
  }

  // 시트 목록 배열을 어떤 키/구조(문자열 배열 또는 객체 배열)로 오든 추출
  function extractSheetsList(rawObj) {
    const candidates = [
      rawObj.sheets,
      rawObj.sheetNames,
      rawObj.sheet_names,
      rawObj.tables,
      rawObj.tabs,
      rawObj.list
    ];

    let found = candidates.find((c) => Array.isArray(c) && c.length > 0);

    // 위 키가 없으면 객체 내부의 첫 번째 배열 속성을 탐색
    if (!found) {
      for (const val of Object.values(rawObj)) {
        if (Array.isArray(val) && val.length > 0) {
          found = val;
          break;
        }
      }
    }

    if (!found) return [];

    return found
      .map((item) => {
        if (typeof item === 'string') {
          return { value: item, label: item };
        }
        if (item && typeof item === 'object') {
          const val = item.name ?? item.sheet ?? item.sheet_name ?? item.id ?? item.value ?? '';
          const lbl = item.label ?? item.title ?? item.display ?? val;
          return { value: String(val), label: String(lbl || val) };
        }
        return null;
      })
      .filter((x) => x && x.value);
  }

  // worker.js 부문 행 필드 유연 정규화
  function normalizeSector(raw, idx) {
    const code = raw.code ?? raw.sector_code ?? raw.id ?? `S${String(idx + 1).padStart(3, '0')}`;
    const name = raw.name ?? raw.sector_name ?? raw.sector ?? `부문 ${idx + 1}`;
    const prodMult = Number(
      raw.production_multiplier ??
      raw.output_multiplier ??
      raw.prod_mult ??
      raw.prodMult ??
      raw.col_sum ??
      0
    );
    const bl = Number(
      raw.backward_linkage ??
      raw.bl ??
      raw.backward ??
      raw.power_of_dispersion ??
      0
    );
    const fl = Number(
      raw.forward_linkage ??
      raw.fl ??
      raw.forward ??
      raw.sensitivity_of_dispersion ??
      0
    );
    const vaMult = Number(
      raw.va_multiplier ??
      raw.value_added_multiplier ??
      raw.va_mult ??
      raw.vaMult ??
      0
    );

    return {
      index: raw.index ?? idx,
      code: String(code),
      name: String(name),
      prodMult,
      bl,
      fl,
      vaMult,
      raw
    };
  }

  function classifyLinkage(bl, fl) {
    if (bl >= 1.0 && fl >= 1.0) {
      return { label: '전후방 주도형', cls: 'type-core' };
    }
    if (bl >= 1.0 && fl < 1.0) {
      return { label: '최종수요 견인형', cls: 'type-final' };
    }
    if (bl < 1.0 && fl >= 1.0) {
      return { label: '기초원자재 공급형', cls: 'type-supply' };
    }
    return { label: '독립형 산업', cls: 'type-independent' };
  }

  // ---------------------------------------------------------------------------
  // 테마 전환 (한지 아이보리 <-> 다크모드)
  // ---------------------------------------------------------------------------
  function initTheme() {
    const saved = localStorage.getItem('bok-io-theme') || 'light';
    applyTheme(saved);

    dom.btnTheme.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme');
      const next = current === 'dark' ? 'light' : 'dark';
      applyTheme(next);
    });
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('bok-io-theme', theme);
    const labelSpan = dom.btnTheme.querySelector('span:last-child');
    if (labelSpan) {
      labelSpan.textContent = theme === 'dark' ? '한지 라이트' : '다크모드';
    }
    if (state.sectors.length > 0) {
      renderCharts();
    }
  }

  // ---------------------------------------------------------------------------
  // Web Worker 통신 초기화
  // ---------------------------------------------------------------------------
  function initWorker() {
    state.worker = new Worker('worker.js');

    state.worker.onmessage = (event) => {
      const rawMsg = event.data || {};
      const type = rawMsg.type;
      const data = unwrapMessage(rawMsg);

      // 디버깅용 콘솔 로그 (F12 개발자 도구에서 워커 응답 구조 확인 가능)
      console.debug('[BOK IO Worker -> UI]', type, data);

      switch (type) {
        case 'READY':
          state.engineReady = true;
          dom.btnLoadPreset.disabled = false;
          setEngineStatus('ready', '분석 엔진 준비 완료');
          break;

        case 'LOADED':
          handleExcelLoaded(data);
          break;

        case 'ANALYZED':
          handleAnalyzed(data);
          break;

        case 'SIMULATED':
          handleSimulated(data);
          break;

        case 'DETAILED':
          handleDetailed(data);
          break;

        case 'ERROR':
          setEngineStatus('error', `오류: ${data.message || data.error || '처리 중 문제 발생'}`);
          dom.btnLoadPreset.disabled = false;
          dom.btnRunSim.disabled = false;
          break;

        default:
          break;
      }
    };

    state.worker.onerror = (err) => {
      setEngineStatus('error', '워커 실행 오류 발생');
      console.error('[BOK IO Worker Error]', err);
    };
  }

  // ---------------------------------------------------------------------------
  // 엑셀 로드 및 분석 요청 (최상위 키 + payload 키 동시 전달로 호환성 극대화)
  // ---------------------------------------------------------------------------
  function sendLoadExcelToWorker(buffer, fileName) {
    state.worker.postMessage(
      {
        type: 'LOAD_EXCEL',
        buffer,
        bytes: buffer,
        fileName,
        filename: fileName,
        payload: { buffer, bytes: buffer, fileName, filename: fileName }
      },
      [buffer]
    );
  }

  async function loadPresetExcel() {
    if (!state.engineReady) return;
    const url = dom.presetSelect.value;
    state.currentFileName = url.split('/').pop() || url;

    try {
      dom.btnLoadPreset.disabled = true;
      setEngineStatus('loading', '표준 산업연관표 적재 중...');
      const res = await fetch(encodeURI(url));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buffer = await res.arrayBuffer();
      sendLoadExcelToWorker(buffer, state.currentFileName);
    } catch (err) {
      dom.btnLoadPreset.disabled = false;
      setEngineStatus('error', `파일 로드 실패: ${err.message}`);
    }
  }

  function handleFileUpload(event) {
    const file = event.target.files?.[0];
    if (!file || !state.engineReady) return;

    state.currentFileName = file.name;
    setEngineStatus('loading', `${file.name} 분석 중...`);

    const reader = new FileReader();
    reader.onload = (e) => {
      const buffer = e.target.result;
      sendLoadExcelToWorker(buffer, file.name);
    };
    reader.readAsArrayBuffer(file);
  }

  function handleExcelLoaded(data) {
    dom.btnLoadPreset.disabled = false;
    const sheetEntries = extractSheetsList(data);
    state.sheets = sheetEntries;

    dom.sheetSelect.innerHTML = '';

    if (sheetEntries.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '(불러온 시트 목록이 비어 있습니다 - 콘솔 확인)';
      dom.sheetSelect.appendChild(opt);
      dom.controlFilterPanel.classList.remove('hidden');
      setEngineStatus('error', '시트 목록을 찾지 못했습니다 (F12 콘솔 확인)');
      return;
    }

    sheetEntries.forEach((entry) => {
      const opt = document.createElement('option');
      opt.value = entry.value;
      opt.textContent = entry.label;
      dom.sheetSelect.appendChild(opt);
    });

    dom.controlFilterPanel.classList.remove('hidden');

    // '국산' 거래표 또는 '투입산출' 시트 우선 자동 선택
    const preferred =
      sheetEntries.find((s) => s.label.includes('국산') && s.label.includes('거래')) ||
      sheetEntries.find((s) => s.label.includes('국산') || s.label.includes('총거래') || s.label.includes('투입산출')) ||
      sheetEntries[0];

    if (preferred) {
      dom.sheetSelect.value = preferred.value;
      requestAnalyzeSheet(preferred.value);
    }
  }

  function requestAnalyzeSheet(sheetName) {
    state.currentSheet = sheetName;
    setEngineStatus('loading', `[${sheetName}] 역행렬 산출 중...`);
    state.worker.postMessage({
      type: 'ANALYZE',
      sheetName,
      sheet_name: sheetName,
      sheet: sheetName,
      payload: { sheetName, sheet_name: sheetName, sheet: sheetName }
    });
  }

  // ---------------------------------------------------------------------------
  // 분석 결과 렌더링
  // ---------------------------------------------------------------------------
  function handleAnalyzed(data) {
    setEngineStatus('ready', `분석 완료 (${state.currentFileName})`);

    const rawList =
      data.sectors ||
      data.results ||
      data.table ||
      data.rows ||
      data.items ||
      [];

    state.sectors = rawList.map((item, idx) => normalizeSector(item, idx));
    state.filteredSectors = [...state.sectors];

    const n = state.sectors.length;
    dom.sheetInfoBox.innerHTML = `
      <strong>${escapeHtml(state.currentSheet)}</strong><br/>
      분류 규모: <strong>${n}개 산업부문</strong> (${n} &times; ${n} 레온티에프 역행렬)
    `;

    dom.welcomeBox.classList.add('hidden');
    dom.controlSimPanel.classList.remove('hidden');
    dom.kpiSection.classList.remove('hidden');
    dom.chartSection.classList.remove('hidden');
    dom.sectorTableCard.classList.remove('hidden');
    dom.simResultCard.classList.add('hidden');

    populateSimSelect(state.sectors);
    renderKpiStrip(state.sectors);
    renderSectorTable(state.filteredSectors);
    renderCharts();
  }

  function populateSimSelect(sectors) {
    dom.simSector.innerHTML = '';
    sectors.forEach((s) => {
      const opt = document.createElement('option');
      opt.value = s.code;
      opt.dataset.index = s.index;
      opt.textContent = `[${s.code}] ${s.name}`;
      dom.simSector.appendChild(opt);
    });
  }

  function renderKpiStrip(sectors) {
    if (!sectors.length) return;
    const avgProd = sectors.reduce((acc, s) => acc + s.prodMult, 0) / sectors.length;
    const topProd = [...sectors].sort((a, b) => b.prodMult - a.prodMult)[0];
    const topBL = [...sectors].sort((a, b) => b.bl - a.bl)[0];
    const topFL = [...sectors].sort((a, b) => b.fl - a.fl)[0];

    dom.kpiSection.innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">전산업 평균 생산유발계수</div>
        <div class="kpi-value">${fmtNum(avgProd, 3)}</div>
        <div class="kpi-sub">총 ${sectors.length}개 산업부문 산술평균</div>
      </div>
      <div class="kpi-card kpi-blue">
        <div class="kpi-label">최고 생산유발 산업</div>
        <div class="kpi-value">${fmtNum(topProd.prodMult, 3)}</div>
        <div class="kpi-sub">[${escapeHtml(topProd.code)}] ${escapeHtml(topProd.name)}</div>
      </div>
      <div class="kpi-card kpi-crimson">
        <div class="kpi-label">최고 후방연쇄 (영향력계수)</div>
        <div class="kpi-value">${fmtNum(topBL.bl, 3)}</div>
        <div class="kpi-sub">[${escapeHtml(topBL.code)}] ${escapeHtml(topBL.name)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">최고 전방연쇄 (감응도계수)</div>
        <div class="kpi-value">${fmtNum(topFL.fl, 3)}</div>
        <div class="kpi-sub">[${escapeHtml(topFL.code)}] ${escapeHtml(topFL.name)}</div>
      </div>
    `;
  }

  function renderSectorTable(sectors) {
    dom.searchMeta.textContent = `표시 부문: ${sectors.length} / 전체 ${state.sectors.length}개 부문`;
    const rowsHtml = sectors
      .map((s) => {
        const badge = classifyLinkage(s.bl, s.fl);
        return `
          <tr>
            <td class="mono-num">${escapeHtml(s.code)}</td>
            <td><strong>${escapeHtml(s.name)}</strong></td>
            <td><span class="sector-type-badge ${badge.cls}">${badge.label}</span></td>
            <td class="num">${fmtNum(s.prodMult, 3)}</td>
            <td class="num">${fmtNum(s.bl, 3)}</td>
            <td class="num">${fmtNum(s.fl, 3)}</td>
            <td class="num">${s.vaMult ? fmtNum(s.vaMult, 3) : '-'}</td>
            <td class="center">
              <button type="button" class="btn btn-outline-gold btn-sm btn-detail" data-code="${escapeHtml(s.code)}" data-index="${s.index}">
                구조 분석
              </button>
            </td>
          </tr>
        `;
      })
      .join('');

    dom.sectorTbody.innerHTML = rowsHtml;
  }

  // ---------------------------------------------------------------------------
  // 차트 렌더링 (고해상도 Canvas: 사분면 분포도 & 상위 생산유발 막대)
  // ---------------------------------------------------------------------------
  function getChartColors() {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    return {
      bg: isDark ? '#171D26' : '#FCFBF8',
      grid: isDark ? '#2B3442' : '#E5DFD2',
      axis: isDark ? '#858A91' : '#6E737B',
      text: isDark ? '#F2EFE9' : '#1B2028',
      muted: isDark ? '#9AA0A8' : '#6E737B',
      gold: isDark ? '#C5AB68' : '#998249',
      blue: isDark ? '#4B8DF8' : '#0D47A1',
      crimson: isDark ? '#EF5350' : '#C62828'
    };
  }

  function setupHiDpiCanvas(canvas) {
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(300, Math.floor(rect.width * dpr));
    canvas.height = Math.max(260, Math.floor(rect.height * dpr));
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, width: rect.width, height: rect.height };
  }

  function renderCharts() {
    renderLinkageScatter();
    renderTopImpactBars();
  }

  function renderLinkageScatter() {
    const { ctx, width, height } = setupHiDpiCanvas(dom.linkageCanvas);
    const c = getChartColors();
    const pad = { top: 22, right: 24, bottom: 38, left: 46 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    ctx.clearRect(0, 0, width, height);

    const maxBL = Math.max(1.8, ...state.sectors.map((s) => s.bl)) * 1.08;
    const maxFL = Math.max(1.8, ...state.sectors.map((s) => s.fl)) * 1.08;

    const toX = (bl) => pad.left + (bl / maxBL) * plotW;
    const toY = (fl) => pad.top + plotH - (fl / maxFL) * plotH;

    const x1 = toX(1.0);
    const y1 = toY(1.0);
    ctx.fillStyle = 'rgba(153, 130, 73, 0.08)';
    ctx.fillRect(x1, pad.top, pad.left + plotW - x1, y1 - pad.top);

    ctx.strokeStyle = c.grid;
    ctx.lineWidth = 1;
    ctx.strokeRect(pad.left, pad.top, plotW, plotH);

    ctx.save();
    ctx.strokeStyle = c.crimson;
    ctx.lineWidth = 1.3;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(x1, pad.top);
    ctx.lineTo(x1, pad.top + plotH);
    ctx.moveTo(pad.left, y1);
    ctx.lineTo(pad.left + plotW, y1);
    ctx.stroke();
    ctx.restore();

    state.sectors.forEach((s) => {
      const px = toX(s.bl);
      const py = toY(s.fl);
      const isCore = s.bl >= 1.0 && s.fl >= 1.0;

      ctx.beginPath();
      ctx.arc(px, py, isCore ? 4.8 : 3.8, 0, Math.PI * 2);
      ctx.fillStyle = isCore ? c.gold : c.blue;
      ctx.fill();

      if (isCore && state.sectors.length <= 90) {
        ctx.fillStyle = c.text;
        ctx.font = '10px Pretendard, sans-serif';
        ctx.fillText(s.name.slice(0, 8), px + 6, py + 3);
      }
    });

    ctx.fillStyle = c.muted;
    ctx.font = '11px Pretendard, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('후방연쇄효과 (영향력계수)', pad.left + plotW / 2, height - 10);

    ctx.save();
    ctx.translate(14, pad.top + plotH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('전방연쇄효과 (감응도계수)', 0, 0);
    ctx.restore();
  }

  function renderTopImpactBars() {
    const { ctx, width, height } = setupHiDpiCanvas(dom.impactCanvas);
    const c = getChartColors();
    const top12 = [...state.sectors].sort((a, b) => b.prodMult - a.prodMult).slice(0, 12);

    const pad = { top: 10, right: 48, bottom: 22, left: 132 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    ctx.clearRect(0, 0, width, height);
    if (!top12.length) return;

    const maxVal = Math.max(...top12.map((s) => s.prodMult)) * 1.12;
    const rowH = plotH / top12.length;
    const barH = Math.min(16, rowH * 0.62);

    top12.forEach((s, i) => {
      const y = pad.top + i * rowH + (rowH - barH) / 2;
      const bw = (s.prodMult / maxVal) * plotW;

      ctx.fillStyle = i === 0 ? c.crimson : c.blue;
      ctx.fillRect(pad.left, y, bw, barH);

      ctx.fillStyle = c.text;
      ctx.font = i === 0 ? 'bold 11px Pretendard, sans-serif' : '11px Pretendard, sans-serif';
      ctx.textAlign = 'right';
      const label = s.name.length > 11 ? `${s.name.slice(0, 11)}…` : s.name;
      ctx.fillText(label, pad.left - 8, y + barH - 3);

      ctx.fillStyle = i === 0 ? c.crimson : c.muted;
      ctx.font = '600 11px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(fmtNum(s.prodMult, 3), pad.left + bw + 6, y + barH - 3);
    });
  }

  // ---------------------------------------------------------------------------
  // 최종수요 충격 시뮬레이션
  // ---------------------------------------------------------------------------
  function runSimulation() {
    if (!state.engineReady || !state.sectors.length) return;
    const sectorCode = dom.simSector.value;
    const selectedOpt = dom.simSector.selectedOptions[0];
    const sectorIndex = Number(selectedOpt?.dataset.index ?? 0);
    const amount = Number(dom.simAmount.value) || 1000;

    dom.btnRunSim.disabled = true;
    setEngineStatus('loading', '파급효과 시뮬레이션 연산 중...');

    state.worker.postMessage({
      type: 'SIMULATE',
      sheetName: state.currentSheet,
      sheet_name: state.currentSheet,
      sectorCode,
      sector_code: sectorCode,
      sectorIndex,
      sector_index: sectorIndex,
      index: sectorIndex,
      amount,
      shock: amount,
      payload: {
        sheetName: state.currentSheet,
        sheet_name: state.currentSheet,
        sectorCode,
        sector_code: sectorCode,
        sectorIndex,
        sector_index: sectorIndex,
        index: sectorIndex,
        amount,
        shock: amount
      }
    });
  }

  function handleSimulated(data) {
    dom.btnRunSim.disabled = false;
    setEngineStatus('ready', '시뮬레이션 완료');
    state.lastSimResult = data;

    const targetName = data.sectorName || data.sector_name || dom.simSector.selectedOptions[0]?.textContent || '';
    const amount = Number(data.amount ?? data.shock ?? dom.simAmount.value);
    const rows = data.impacts || data.results || data.sectors || data.rows || [];

    const totalEffect =
      Number(data.totalOutput ?? data.total_output ?? data.totalEffect ?? data.total_effect) ||
      rows.reduce((sum, r) => sum + Number(r.total ?? r.effect ?? r.output ?? 0), 0);
    const directEffect = Number(data.directEffect ?? data.direct_effect ?? amount);
    const indirectEffect = Number(
      data.indirectEffect ?? data.indirect_effect ?? Math.max(0, totalEffect - directEffect)
    );
    const vaEffect = Number(data.totalVa ?? data.total_va ?? data.vaEffect ?? data.va_effect ?? 0);

    dom.simResultTitle.textContent = `${targetName} 최종수요 ${fmtAmount(amount, 0)}십억 원 변동 파급효과`;
    dom.simKpiStrip.innerHTML = `
      <div class="sim-kpi-item">
        <span>최종수요 투입 충격</span>
        <strong>${fmtAmount(amount, 1)} 십억 원</strong>
      </div>
      <div class="sim-kpi-item">
        <span>총 생산유발액</span>
        <strong style="color: var(--red-taegeuk);">${fmtAmount(totalEffect, 1)} 십억 원</strong>
      </div>
      <div class="sim-kpi-item">
        <span>간접 파급유발액</span>
        <strong>${fmtAmount(indirectEffect, 1)} 십억 원</strong>
      </div>
      <div class="sim-kpi-item">
        <span>부가가치유발액</span>
        <strong>${vaEffect ? `${fmtAmount(vaEffect, 1)} 십억 원` : `${fmtNum(totalEffect / (amount || 1), 3)} 배`}</strong>
      </div>
    `;

    const sorted = [...rows]
      .map((r, idx) => {
        const total = Number(r.total ?? r.effect ?? r.output ?? 0);
        const direct = Number(r.direct ?? (idx === 0 ? amount : 0));
        const indirect = Number(r.indirect ?? Math.max(0, total - direct));
        return {
          code: r.code ?? r.sector_code ?? '-',
          name: r.name ?? r.sector_name ?? `부문 ${idx + 1}`,
          direct,
          indirect,
          total
        };
      })
      .sort((a, b) => b.total - a.total);

    dom.simTbody.innerHTML = sorted
      .slice(0, 50)
      .map((item, idx) => {
        const share = totalEffect > 0 ? (item.total / totalEffect) * 100 : 0;
        const isFirst = idx === 0;
        return `
          <tr class="${isFirst ? 'row-rank-1' : ''}">
            <td><span class="rank-badge ${isFirst ? 'rank-1' : ''}">${idx + 1}</span></td>
            <td class="mono-num">${escapeHtml(item.code)}</td>
            <td><strong>${escapeHtml(item.name)}</strong></td>
            <td class="num">${fmtAmount(item.direct, 2)}</td>
            <td class="num">${fmtAmount(item.indirect, 2)}</td>
            <td class="num"><strong>${fmtAmount(item.total, 2)}</strong></td>
            <td class="num">${fmtNum(share, 2)}%</td>
          </tr>
        `;
      })
      .join('');

    dom.simResultCard.classList.remove('hidden');
    dom.simResultCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // ---------------------------------------------------------------------------
  // 산업부문 상세 모달
  // ---------------------------------------------------------------------------
  function requestSectorDetail(code, index) {
    const idx = Number(index);
    state.worker.postMessage({
      type: 'DETAIL',
      sheetName: state.currentSheet,
      sheet_name: state.currentSheet,
      sectorCode: code,
      sector_code: code,
      sectorIndex: idx,
      sector_index: idx,
      index: idx,
      payload: {
        sheetName: state.currentSheet,
        sheet_name: state.currentSheet,
        sectorCode: code,
        sector_code: code,
        sectorIndex: idx,
        sector_index: idx,
        index: idx
      }
    });
  }

  function handleDetailed(data) {
    const sector = state.sectors.find((s) => s.code === String(data.code ?? data.sectorCode ?? data.sector_code)) || state.sectors[0];
    const title = data.name || data.sector_name || sector?.name || '산업부문 상세 분석';
    const code = data.code || data.sector_code || sector?.code || '';

    const backwardTop = data.topInputs || data.top_inputs || data.backwardTop || data.backward || data.suppliers || [];
    const forwardTop = data.topOutputs || data.top_outputs || data.forwardTop || data.forward || data.consumers || [];

    dom.modalTitle.textContent = `[${code}] ${title} — 전·후방 파급구조`;
    dom.modalBody.innerHTML = `
      <div class="modal-metrics-row">
        <div class="modal-metric-box">
          <span>생산유발계수</span>
          <strong>${fmtNum(data.prodMult ?? data.production_multiplier ?? sector?.prodMult, 4)}</strong>
        </div>
        <div class="modal-metric-box">
          <span>영향력계수 (후방)</span>
          <strong>${fmtNum(data.bl ?? data.backward_linkage ?? sector?.bl, 4)}</strong>
        </div>
        <div class="modal-metric-box">
          <span>감응도계수 (전방)</span>
          <strong>${fmtNum(data.fl ?? data.forward_linkage ?? sector?.fl, 4)}</strong>
        </div>
        <div class="modal-metric-box">
          <span>부가가치유발계수</span>
          <strong>${fmtNum(data.vaMult ?? data.va_multiplier ?? sector?.vaMult, 4)}</strong>
        </div>
      </div>

      <div class="modal-split-grid">
        <div class="modal-subtable">
          <h4>후방연쇄 주요 유발 부문 (원재료 투입 의존)</h4>
          <table class="bok-table">
            <thead><tr><th>부문명</th><th class="num">유발계수</th></tr></thead>
            <tbody>
              ${
                backwardTop.length
                  ? backwardTop
                      .slice(0, 8)
                      .map(
                        (r) =>
                          `<tr><td>${escapeHtml(r.name ?? r.sector_name ?? r.sector)}</td><td class="num">${fmtNum(r.value ?? r.coeff ?? r.multiplier, 4)}</td></tr>`
                      )
                      .join('')
                  : '<tr><td colspan="2">상세 데이터 없음</td></tr>'
              }
            </tbody>
          </table>
        </div>

        <div class="modal-subtable">
          <h4>전방연쇄 주요 수요 부문 (중간재 공급 경로)</h4>
          <table class="bok-table">
            <thead><tr><th>부문명</th><th class="num">유발계수</th></tr></thead>
            <tbody>
              ${
                forwardTop.length
                  ? forwardTop
                      .slice(0, 8)
                      .map(
                        (r) =>
                          `<tr><td>${escapeHtml(r.name ?? r.sector_name ?? r.sector)}</td><td class="num">${fmtNum(r.value ?? r.coeff ?? r.multiplier, 4)}</td></tr>`
                      )
                      .join('')
                  : '<tr><td colspan="2">상세 데이터 없음</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>
    `;

    dom.detailModal.classList.remove('hidden');
  }

  // ---------------------------------------------------------------------------
  // CSV 내보내기
  // ---------------------------------------------------------------------------
  function downloadCsv(filename, rows) {
    const csvContent = '\uFEFF' + rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  function exportSectorsCsv() {
    if (!state.sectors.length) return;
    const header = ['부문코드', '산업부문명', '산업유형', '생산유발계수', '영향력계수(후방)', '감응도계수(전방)', '부가가치유발계수'];
    const body = state.sectors.map((s) => [
      s.code,
      s.name,
      classifyLinkage(s.bl, s.fl).label,
      s.prodMult.toFixed(6),
      s.bl.toFixed(6),
      s.fl.toFixed(6),
      s.vaMult.toFixed(6)
    ]);
    downloadCsv(`BOK_2023_IO_Multipliers_${state.currentSheet}.csv`, [header, ...body]);
  }

  function exportSimCsv() {
    if (!state.lastSimResult) return;
    const rows = state.lastSimResult.impacts || state.lastSimResult.results || [];
    const header = ['순위', '부문코드', '산업부문명', '직접효과(십억원)', '간접효과(십억원)', '총파급효과(십억원)'];
    const body = rows.map((r, i) => [
      i + 1,
      r.code ?? '',
      r.name ?? '',
      Number(r.direct ?? 0).toFixed(4),
      Number(r.indirect ?? 0).toFixed(4),
      Number(r.total ?? r.effect ?? 0).toFixed(4)
    ]);
    downloadCsv(`BOK_2023_IO_Simulation_${state.currentSheet}.csv`, [header, ...body]);
  }

  // ---------------------------------------------------------------------------
  // 이벤트 바인딩
  // ---------------------------------------------------------------------------
  function bindEvents() {
    dom.btnLoadPreset.addEventListener('click', loadPresetExcel);
    dom.fileUpload.addEventListener('change', handleFileUpload);

    dom.sheetSelect.addEventListener('change', (e) => {
      if (e.target.value) requestAnalyzeSheet(e.target.value);
    });

    dom.sectorSearch.addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      state.filteredSectors = q
        ? state.sectors.filter((s) => s.code.toLowerCase().includes(q) || s.name.toLowerCase().includes(q))
        : [...state.sectors];
      renderSectorTable(state.filteredSectors);
    });

    dom.btnRunSim.addEventListener('click', runSimulation);
    dom.btnExportSectors.addEventListener('click', exportSectorsCsv);
    dom.btnExportSim.addEventListener('click', exportSimCsv);

    dom.sectorTbody.addEventListener('click', (e) => {
      const btn = e.target.closest('.btn-detail');
      if (btn) {
        requestSectorDetail(btn.dataset.code, btn.dataset.index);
      }
    });

    dom.btnCloseModal.addEventListener('click', () => {
      dom.detailModal.classList.add('hidden');
    });

    dom.detailModal.addEventListener('click', (e) => {
      if (e.target === dom.detailModal) {
        dom.detailModal.classList.add('hidden');
      }
    });

    window.addEventListener('resize', () => {
      if (state.sectors.length > 0) {
        renderCharts();
      }
    });
  }

  // 부트스트랩
  initTheme();
  bindEvents();
  initWorker();
})();
