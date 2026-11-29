// app.js - 한국은행(BOK) 헤리티지 테마 대시보드 컨트롤러 & Canvas 시각화
const worker = new Worker("worker.js");

const engineStatus = document.getElementById("engine-status");
const btnTheme = document.getElementById("btn-theme");
const presetSelect = document.getElementById("preset-select");
const btnLoadPreset = document.getElementById("btn-load-preset");
const fileUpload = document.getElementById("file-upload");

const filterPanel = document.getElementById("control-filter-panel");
const simPanel = document.getElementById("control-sim-panel");
const sheetSelect = document.getElementById("sheet-select");
const sheetInfoBox = document.getElementById("sheet-info-box");
const sectorSearch = document.getElementById("sector-search");
const searchMeta = document.getElementById("search-meta");

const simSector = document.getElementById("sim-sector");
const simAmount = document.getElementById("sim-amount");
const btnRunSim = document.getElementById("btn-run-sim");

const welcomeBox = document.getElementById("welcome-box");
const kpiSection = document.getElementById("kpi-section");
const chartSection = document.getElementById("chart-section");
const simResultCard = document.getElementById("sim-result-card");
const simResultTitle = document.getElementById("sim-result-title");
const simKpiStrip = document.getElementById("sim-kpi-strip");
const simTbody = document.getElementById("sim-tbody");
const sectorTableCard = document.getElementById("sector-table-card");
const sectorTbody = document.getElementById("sector-tbody");

const linkageCanvas = document.getElementById("linkage-canvas");
const impactCanvas = document.getElementById("impact-canvas");
const impactCaption = document.getElementById("impact-caption");

const btnExportSim = document.getElementById("btn-export-sim");
const btnExportSectors = document.getElementById("btn-export-sectors");

const detailModal = document.getElementById("detail-modal");
const modalTitle = document.getElementById("modal-title");
const modalBody = document.getElementById("modal-body");
const btnCloseModal = document.getElementById("btn-close-modal");

let allSectors = [];
let lastSimData = null;

// 다크/라이트 테마 전환
btnTheme.addEventListener("click", () => {
  const html = document.documentElement;
  const next = html.getAttribute("data-theme") === "dark" ? "light" : "dark";
  html.setAttribute("data-theme", next);
  if (allSectors.length) drawLinkageChart(allSectors);
  if (lastSimData) drawImpactChart(lastSimData.impacts.slice(0, 10));
});

function setEngineStatus(text, cls) {
  engineStatus.textContent = text;
  engineStatus.className = `status-pill ${cls}`;
}

worker.onmessage = (e) => {
  const { type, data, message } = e.data;

  if (type === "READY") {
    setEngineStatus("● Pyodide 연산 엔진 준비 완료", "ready");
    presetSelect.disabled = false;
    btnLoadPreset.disabled = false;
    fileUpload.disabled = false;
  }

  if (type === "ERROR") {
    setEngineStatus("● 연산 오류 발생", "error");
    alert(message);
  }

  if (type === "LOADED") {
    sheetSelect.innerHTML = "";
    data.sheets.forEach((s) => {
      const opt = document.createElement("option");
      opt.value = s.sheet_name;
      opt.textContent = `${s.sheet_name} (${s.n_sectors}부문)`;
      sheetSelect.appendChild(opt);
    });
    sheetSelect.value = data.default_sheet;
    filterPanel.classList.remove("hidden");
    simPanel.classList.remove("hidden");
    requestAnalyze(data.default_sheet);
  }

  if (type === "ANALYZED") {
    allSectors = data.sectors;
    welcomeBox.classList.add("hidden");
    kpiSection.classList.remove("hidden");
    chartSection.classList.remove("hidden");
    sectorTableCard.classList.remove("hidden");
    simResultCard.classList.add("hidden");

    sheetInfoBox.textContent = `분류: ${data.summary.level_label} | 단위: ${data.summary.unit}`;
    searchMeta.textContent = `전체 ${allSectors.length}개 산업부문 표시 중`;
    renderMainKpis(data.summary);
    renderSectorRows(allSectors);
    fillSimSelect(allSectors);
    drawLinkageChart(allSectors);
    setEngineStatus(`● ${data.summary.level_label} 분석 완료`, "ready");
  }

  if (type === "SIMULATED") {
    lastSimData = data;
    simResultCard.classList.remove("hidden");
    renderSimulation(data);
    drawImpactChart(data.impacts.slice(0, 10));
    setEngineStatus("● 파급효과 시뮬레이션 완료", "ready");
  }

  if (type === "DETAILED") {
    renderModal(data);
  }
};

// 내장 프리셋 엑셀 로드
btnLoadPreset.addEventListener("click", async () => {
  const path = presetSelect.value;
  const label = presetSelect.options[presetSelect.selectedIndex].text;
  try {
    setEngineStatus("● 엑셀 데이터 로딩 중...", "loading");
    const res = await fetch(encodeURI(path));
    if (!res.ok) throw new Error(`파일을 찾을 수 없습니다: ${path}`);
    const buffer = await res.arrayBuffer();
    worker.postMessage({ type: "LOAD_EXCEL", payload: { buffer, label } }, [buffer]);
  } catch (err) {
    setEngineStatus("● 파일 로드 실패", "error");
    alert(err.message);
  }
});

// 로컬 파일 업로드
fileUpload.addEventListener("change", async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  setEngineStatus(`● ${f.name} 분석 중...`, "loading");
  const buffer = await f.arrayBuffer();
  worker.postMessage({ type: "LOAD_EXCEL", payload: { buffer, label: f.name } }, [buffer]);
});

sheetSelect.addEventListener("change", () => requestAnalyze(sheetSelect.value));

function requestAnalyze(sheetName) {
  sectorSearch.value = "";
  setEngineStatus(`● [${sheetName}] 행렬 계산 중...`, "loading");
  worker.postMessage({ type: "ANALYZE", payload: { sheetName } });
}

// 실시간 산업부문 검색
sectorSearch.addEventListener("input", () => {
  const q = sectorSearch.value.trim().toLowerCase();
  const filtered = q
    ? allSectors.filter((s) => s.code.toLowerCase().includes(q) || s.name.toLowerCase().includes(q))
    : allSectors;
  renderSectorRows(filtered);
  searchMeta.textContent = q
    ? `'${sectorSearch.value}' 검색 결과: ${filtered.length}개 부문`
    : `전체 ${allSectors.length}개 산업부문 표시 중`;
});

function renderMainKpis(s) {
  kpiSection.innerHTML = `
    <div class="kpi-box">
      <div class="lbl">전산업 총산출액 합계</div>
      <div class="val">${Math.round(s.total_output).toLocaleString()}</div>
      <div class="sub">단위: ${s.unit} (${s.level_label})</div>
    </div>
    <div class="kpi-box">
      <div class="lbl">전산업 총부가가치 합계</div>
      <div class="val">${Math.round(s.total_va).toLocaleString()}</div>
      <div class="sub">단위: ${s.unit} (평균 생산유발 ${s.avg_prod_mult})</div>
    </div>
    <div class="kpi-box">
      <div class="lbl">최고 영향력계수 (후방연쇄)</div>
      <div class="val" style="font-size:1.05rem;">${s.top_bl_name}</div>
      <div class="sub">지수: ${s.top_bl_val.toFixed(4)} (평균=1.0000)</div>
    </div>
    <div class="kpi-box">
      <div class="lbl">최고 감응도계수 (전방연쇄)</div>
      <div class="val" style="font-size:1.05rem;">${s.top_fl_name}</div>
      <div class="sub">지수: ${s.top_fl_val.toFixed(4)} (평균=1.0000)</div>
    </div>
  `;
}

function renderSectorRows(list) {
  sectorTbody.innerHTML = "";
  list.forEach((s) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><strong>${s.code}</strong></td>
      <td>${s.name}</td>
      <td>${s.output.toLocaleString()}</td>
      <td>${s.va_ratio.toFixed(2)}%</td>
      <td>${s.loc_rate.toFixed(2)}%</td>
      <td><strong>${s.bl.toFixed(4)}</strong></td>
      <td><strong>${s.fl.toFixed(4)}</strong></td>
      <td>${s.va_mult.toFixed(4)}</td>
      <td>${s.imp_mult.toFixed(4)}</td>
      <td><span class="pill ${s.tag}">${s.cat}</span></td>
      <td><button class="btn-outline" onclick="openSectorModal(${s.index})">상세구조</button></td>
    `;
    sectorTbody.appendChild(tr);
  });
}

function fillSimSelect(list) {
  simSector.innerHTML = "";
  list.forEach((s) => {
    const opt = document.createElement("option");
    opt.value = s.index;
    opt.textContent = `[${s.code}] ${s.name}`;
    simSector.appendChild(opt);
  });
}

btnRunSim.addEventListener("click", () => {
  const sectorIdx = parseInt(simSector.value, 10);
  const shockVal = parseFloat(simAmount.value);
  if (isNaN(shockVal) || shockVal <= 0) {
    alert("0보다 큰 최종수요 증가액(백만 원)을 입력하십시오.");
    return;
  }
  setEngineStatus("● 경제파급효과 연산 중...", "loading");
  worker.postMessage({
    type: "SIMULATE",
    payload: { sheetName: sheetSelect.value, sectorIdx, shockVal },
  });
});

function renderSimulation(res) {
  simResultTitle.textContent = `${res.target} 최종수요 +${res.shock.toLocaleString()} ${res.unit} 증가 시 파급효과`;
  simKpiStrip.innerHTML = `
    <div class="mini-kpi"><div class="k">총 생산유발액 (ΔX)</div><div class="v">${res.tot_dx.toLocaleString()} ${res.unit}</div></div>
    <div class="mini-kpi"><div class="k">국산 생산유발승수</div><div class="v">${res.mult.toFixed(4)} 원/원</div></div>
    <div class="mini-kpi"><div class="k">총 부가가치유발액 (ΔV)</div><div class="v">${res.tot_dv.toLocaleString()} ${res.unit}</div></div>
    <div class="mini-kpi"><div class="k">총 수입유발액 (ΔM)</div><div class="v">${res.tot_dm.toLocaleString()} ${res.unit}</div></div>
  `;

  simTbody.innerHTML = "";
  res.impacts.slice(0, 20).forEach((r, idx) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${idx + 1}</td>
      <td><strong>${r.code}</strong></td>
      <td>${r.name}</td>
      <td>${r.a_dom.toFixed(4)}</td>
      <td>${r.b_dom.toFixed(4)}</td>
      <td><strong>${r.dx.toLocaleString()}</strong></td>
      <td>${r.dv.toLocaleString()}</td>
      <td>${r.dm.toLocaleString()}</td>
      <td>${r.share.toFixed(2)}%</td>
    `;
    simTbody.appendChild(tr);
  });
}

// 한국은행 4색 4사분면 연쇄효과 산점도
function drawLinkageChart(sectors) {
  const ctx = linkageCanvas.getContext("2d");
  const W = linkageCanvas.width;
  const H = linkageCanvas.height;
  const pad = 44;
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";

  ctx.clearRect(0, 0, W, H);
  const axisColor = isDark ? "#64748b" : "#998249";
  const textColor = isDark ? "#e2e8f0" : "#1c2127";

  const maxX = Math.max(1.8, ...sectors.map((s) => s.bl)) * 1.05;
  const maxY = Math.max(1.8, ...sectors.map((s) => s.fl)) * 1.05;
  const toX = (v) => pad + (v / maxX) * (W - pad * 1.5);
  const toY = (v) => H - pad - (v / maxY) * (H - pad * 1.5);

  // 기준선 (1.0, 1.0) - 태극 적색 점선
  ctx.save();
  ctx.strokeStyle = "#c62828";
  ctx.setLineDash([4, 4]);
  ctx.beginPath();
  ctx.moveTo(toX(1.0), pad * 0.5);
  ctx.lineTo(toX(1.0), H - pad);
  ctx.moveTo(pad, toY(1.0));
  ctx.lineTo(W - pad * 0.5, toY(1.0));
  ctx.stroke();
  ctx.restore();

  // 외곽 축 - 황동 골드
  ctx.strokeStyle = axisColor;
  ctx.beginPath();
  ctx.moveTo(pad, pad * 0.5);
  ctx.lineTo(pad, H - pad);
  ctx.lineTo(W - pad * 0.5, H - pad);
  ctx.stroke();

  ctx.fillStyle = textColor;
  ctx.font = "11px Pretendard, sans-serif";
  ctx.fillText("영향력계수 (BL) →", W - 125, H - 12);
  ctx.fillText("↑ 감응도계수 (FL)", 10, 18);
  ctx.fillText("1.0", toX(1.0) - 8, H - pad + 14);
  ctx.fillText("1.0", pad - 24, toY(1.0) + 4);

  // 한국은행 휘장 4색 매핑
  const colors = {
    core: isDark ? "#c5ab68" : "#998249",  // 황동 골드
    final: isDark ? "#60a5fa" : "#0d47a1", // 태극 청색
    base: isDark ? "#f87171" : "#c62828",  // 태극 적색
    indep: isDark ? "#94a3b8" : "#6e737b"  // 잎사귀 쿨 그레이
  };

  sectors.forEach((s) => {
    const x = toX(s.bl);
    const y = toY(s.fl);
    ctx.fillStyle = colors[s.tag] || colors.core;
    ctx.beginPath();
    ctx.arc(x, y, sectors.length > 100 ? 3.2 : 4.8, 0, Math.PI * 2);
    ctx.fill();

    if (sectors.length <= 40 && (s.bl > 1.15 || s.fl > 1.25)) {
      ctx.fillStyle = textColor;
      ctx.font = "10px Pretendard, sans-serif";
      ctx.fillText(s.name.slice(0, 7), x + 6, y + 3);
    }
  });
}

// 파급효과 TOP 10 수평 막대 차트 (1위: 태극 적, 2~10위: 태극 청/골드 그라데이션)
function drawImpactChart(top10) {
  const ctx = impactCanvas.getContext("2d");
  const W = impactCanvas.width;
  const H = impactCanvas.height;
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  ctx.clearRect(0, 0, W, H);

  const textColor = isDark ? "#f1f0ec" : "#1c2127";
  const maxVal = Math.max(...top10.map((d) => d.dx), 1);
  const leftPad = 148;
  const rightPad = 78;
  const barArea = W - leftPad - rightPad;

  top10.forEach((d, idx) => {
    const y = 20 + idx * 30;
    const bw = (d.dx / maxVal) * barArea;

    ctx.fillStyle = textColor;
    ctx.font = "11px Pretendard, sans-serif";
    ctx.fillText(`${idx + 1}. ${d.name.slice(0, 10)}`, 10, y + 14);

    if (idx === 0) {
      ctx.fillStyle = isDark ? "#ef4444" : "#c62828"; // 1위 충격 본원 부문: 태극 적색
    } else if (idx <= 3) {
      ctx.fillStyle = isDark ? "#3b82f6" : "#0d47a1"; // 2~4위 주요 파급: 태극 청색
    } else {
      ctx.fillStyle = isDark ? "#c5ab68" : "#998249"; // 5~10위 연관 파급: 황동 골드
    }

    ctx.fillRect(leftPad, y + 2, Math.max(bw, 2), 16);

    ctx.fillStyle = textColor;
    ctx.fillText(Math.round(d.dx).toLocaleString(), leftPad + bw + 6, y + 14);
  });
  impactCaption.textContent = `상위 10개 유발 산업 생산유발액 (1위: 태극 적색 · 상위파급: 태극 청색 · 연관산업: 황동 골드)`;
}

// 상세 구조 모달
window.openSectorModal = function (sectorIdx) {
  worker.postMessage({ type: "DETAIL", payload: { sheetName: sheetSelect.value, sectorIdx } });
};

function renderModal(d) {
  modalTitle.textContent = `[${d.code}] ${d.name} — 산업연관 투입·배분 상세 구조`;
  const inRows = d.top_inputs
    .map((r) => `<tr><td>${r.code}</td><td>${r.name}</td><td>${r.tot_amt.toLocaleString()}</td><td>${r.dom_amt.toLocaleString()}</td><td>${r.a_tot.toFixed(4)}</td></tr>`)
    .join("");
  const outRows = d.top_outputs
    .map((r) => `<tr><td>${r.code}</td><td>${r.name}</td><td>${r.tot_amt.toLocaleString()}</td><td>${r.b_dom.toFixed(4)}</td></tr>`)
    .join("");

  modalBody.innerHTML = `
    <p style="font-size:0.88rem;">
      <strong>총산출액:</strong> ${d.output.toLocaleString()} ${d.unit} |
      <strong>부가가치율:</strong> ${d.va_ratio}% |
      <strong>국산화율:</strong> ${d.loc_rate}% |
      <strong>영향력계수:</strong> ${d.bl} |
      <strong>감응도계수:</strong> ${d.fl}
    </p>
    <h4>◆ 주요 중간투입 원재료 TOP 10 (후방연쇄 투입구조)</h4>
    <table>
      <thead><tr><th>코드</th><th>투입 상품부문</th><th>총중간투입액 (${d.unit})</th><th>국산투입액 (${d.unit})</th><th>총투입계수</th></tr></thead>
      <tbody>${inRows}</tbody>
    </table>
    <h4 style="margin-top:16px;">◆ 주요 중간수요 공급처 TOP 10 (전방연쇄 배분구조)</h4>
    <table>
      <thead><tr><th>코드</th><th>수요 산업부문</th><th>총중간공급액 (${d.unit})</th><th>생산유발계수</th></tr></thead>
      <tbody>${outRows}</tbody>
    </table>
  `;
  detailModal.classList.remove("hidden");
}

btnCloseModal.addEventListener("click", () => detailModal.classList.add("hidden"));
detailModal.addEventListener("click", (e) => {
  if (e.target === detailModal) detailModal.classList.add("hidden");
});

// CSV 다운로드 유틸리티
function downloadCSV(filename, headers, rows) {
  const bom = "\uFEFF";
  const csv = bom + [headers.join(","), ...rows.map((r) => r.map((v) => `"${v}"`).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
}

btnExportSectors.addEventListener("click", () => {
  if (!allSectors.length) return;
  downloadCSV(
    `IO_연쇄효과분석_${sheetSelect.value}.csv`,
    ["부문코드", "산업부문명", "총산출액(백만원)", "부가가치율(%)", "국산화율(%)", "영향력계수", "감응도계수", "부가가치유발계수", "수입유발계수", "산업유형"],
    allSectors.map((s) => [s.code, s.name, s.output, s.va_ratio, s.loc_rate, s.bl, s.fl, s.va_mult, s.imp_mult, s.cat])
  );
});

btnExportSim.addEventListener("click", () => {
  if (!lastSimData) return;
  downloadCSV(
    `IO_파급효과시뮬레이션.csv`,
    ["순위", "부문코드", "파급산업부문명", "국산투입계수", "생산유발계수", "생산유발액(백만원)", "부가가치유발액(백만원)", "수입유발액(백만원)", "기여도(%)"],
    lastSimData.impacts.map((r, i) => [i + 1, r.code, r.name, r.a_dom, r.b_dom, r.dx, r.dv, r.dm, r.share])
  );
});