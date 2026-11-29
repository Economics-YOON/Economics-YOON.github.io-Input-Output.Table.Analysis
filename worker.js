// worker.js - Web Worker 내 Pyodide 비동기 연산 엔진
importScripts("https://cdn.jsdelivr.net/pyodide/v0.26.2/full/pyodide.js");

let pyodide = null;

async function boot() {
  try {
    pyodide = await loadPyodide();
    await pyodide.loadPackage(["numpy", "pandas", "micropip"]);
    const micropip = pyodide.pyimport("micropip");
    await micropip.install("openpyxl");

    const res = await fetch("model.py");
    const code = await res.text();
    await pyodide.runPythonAsync(code);

    self.postMessage({ type: "READY" });
  } catch (err) {
    self.postMessage({ type: "ERROR", message: "Pyodide 초기화 오류: " + err.message });
  }
}

boot();

self.onmessage = async (e) => {
  const { type, payload } = e.data;
  if (!pyodide) return;

  try {
    if (type === "LOAD_EXCEL") {
      pyodide.globals.set("raw_bytes", new Uint8Array(payload.buffer));
      pyodide.globals.set("file_label", payload.label || "");
      const out = await pyodide.runPythonAsync(`load_excel_workbook(bytes(raw_bytes), file_label)`);
      self.postMessage({ type: "LOADED", data: JSON.parse(out) });
    }

    if (type === "ANALYZE") {
      pyodide.globals.set("s_name", payload.sheetName);
      const out = await pyodide.runPythonAsync(`get_sheet_analysis(s_name)`);
      self.postMessage({ type: "ANALYZED", data: JSON.parse(out) });
    }

    if (type === "SIMULATE") {
      pyodide.globals.set("s_name", payload.sheetName);
      pyodide.globals.set("s_idx", payload.sectorIdx);
      pyodide.globals.set("s_val", payload.shockVal);
      const out = await pyodide.runPythonAsync(`run_demand_simulation(s_name, int(s_idx), float(s_val))`);
      self.postMessage({ type: "SIMULATED", data: JSON.parse(out) });
    }

    if (type === "DETAIL") {
      pyodide.globals.set("s_name", payload.sheetName);
      pyodide.globals.set("s_idx", payload.sectorIdx);
      const out = await pyodide.runPythonAsync(`get_sector_structure(s_name, int(s_idx))`);
      self.postMessage({ type: "DETAILED", data: JSON.parse(out) });
    }
  } catch (err) {
    self.postMessage({ type: "ERROR", message: err.message });
  }
};