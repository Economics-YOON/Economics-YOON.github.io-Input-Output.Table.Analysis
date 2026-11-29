import io
import json
import numpy as np
import pandas as pd

CACHE = {}


def _detect_level(n: int, file_label: str = "") -> str:
    if n <= 35 or "대분류" in file_label:
        return f"통합대분류 ({n}부문)"
    elif n <= 90 or "중분류" in file_label:
        return f"통합중분류 ({n}부문)"
    elif n <= 170 or "소분류" in file_label:
        return f"통합소분류 ({n}부문)"
    else:
        return f"기본부문 ({n}부문)"


def _extract_matrix_from_sheet(df: pd.DataFrame):
    """
    한국은행 2023 연장표 표준 레이아웃 파싱:
    - Row 4 (index 3): 단위 표기 ('단위 : 백만원')
    - Row 5 (index 4): 열 부문코드 (Col 3 / index 2 부터 시작)
    - Row 6 (index 5): 열 부문명
    - Row 7 (index 6)~: 행 부문코드(col 0), 부문명(col 1), 거래액(col 2~)
    - 종료 기준: 코드 '9590'(중간투입계/열합) 또는 '9090'(중간수요계) 직전까지
    """
    rows, cols = df.shape
    if rows < 10 or cols < 6:
        return None

    # 데이터 시작점 자동 탐색 (기본 index 6, col 2)
    start_r, start_c = 6, 2
    for r in range(min(12, rows)):
        for c in range(min(6, cols)):
            val = pd.to_numeric(df.iloc[r, c], errors="coerce")
            if pd.notna(val) and pd.notna(df.iloc[r, 0]) and pd.notna(df.iloc[r, 1]):
                start_r, start_c = r, c
                break
        else:
            continue
        break

    stop_codes = {"9590", "9610", "9690", "9790", "9801", "9819", "9090"}
    stop_names = ("중간투입계", "중간수요계", "총투입계", "부가가치계", "열합", "영향력계수")

    codes, names = [], []
    for r in range(start_r, rows):
        c_val = str(df.iloc[r, 0]).strip() if pd.notna(df.iloc[r, 0]) else ""
        n_val = str(df.iloc[r, 1]).strip() if pd.notna(df.iloc[r, 1]) else ""
        if not c_val and not n_val:
            break
        if c_val in stop_codes or any(k in n_val for k in stop_names):
            break
        codes.append(c_val)
        names.append(n_val)

    n = len(codes)
    if n < 3 or start_c + n > cols:
        return None

    mat = (
        df.iloc[start_r : start_r + n, start_c : start_c + n]
        .apply(pd.to_numeric, errors="coerce")
        .fillna(0.0)
        .to_numpy(dtype=float)
    )

    # 총투입계(9790), 부가가치계(9690) 탐색 (거래표 시트인 경우)
    X, V = None, None
    for r in range(start_r + n, min(rows, start_r + n + 12)):
        c_val = str(df.iloc[r, 0]).strip() if pd.notna(df.iloc[r, 0]) else ""
        n_val = str(df.iloc[r, 1]).strip() if pd.notna(df.iloc[r, 1]) else ""
        row_nums = (
            df.iloc[r, start_c : start_c + n]
            .apply(pd.to_numeric, errors="coerce")
            .fillna(0.0)
            .to_numpy(dtype=float)
        )
        if c_val == "9790" or "총투입" in n_val:
            X = row_nums
        elif c_val == "9690" or "부가가치계" in n_val:
            V = row_nums

    unit_text = "백만 원"
    for r in range(min(5, rows)):
        txt = str(df.iloc[r, 0]) if pd.notna(df.iloc[r, 0]) else ""
        if "단위" in txt:
            unit_text = txt.replace("단위", "").replace(":", "").strip()
            break

    return {
        "n": n,
        "codes": codes,
        "names": names,
        "mat": mat,
        "X": X,
        "V": V,
        "unit": unit_text,
    }


def load_excel_workbook(excel_bytes: bytes, file_label: str = "") -> str:
    """엑셀 내 모든 분석 가능 시트를 파싱하고, 국산·수입·총거래표 연동 모형 구축"""
    global CACHE
    CACHE.clear()

    xls = pd.ExcelFile(io.BytesIO(excel_bytes), engine="openpyxl")
    raw_sheets = {}

    for sname in xls.sheet_names:
        df = pd.read_excel(xls, sheet_name=sname, header=None)
        parsed = _extract_matrix_from_sheet(df)
        if parsed is not None:
            raw_sheets[sname] = parsed

    if not raw_sheets:
        raise ValueError("유효한 산업연관표 정방행렬 시트를 찾지 못했습니다.")

    # 총거래표, 국산거래표, 수입거래표가 함께 있으면 한국은행 공식 I-O 모형 구성
    tot_key = next((k for k in raw_sheets if "총거래표" in k), None)
    dom_key = next((k for k in raw_sheets if "국산거래표" in k), None)
    imp_key = next((k for k in raw_sheets if "수입거래표" in k), None)

    base_key = tot_key or next(iter(raw_sheets))
    base = raw_sheets[base_key]
    n = base["n"]

    Z_tot = base["mat"]
    X = base["X"] if base["X"] is not None else Z_tot.sum(axis=0) * 1.6
    X_safe = np.where(X > 0, X, 1.0)
    V = base["V"] if base["V"] is not None else np.maximum(X - Z_tot.sum(axis=0), 0.0)

    Z_dom = raw_sheets[dom_key]["mat"] if dom_key else Z_tot
    Z_imp = raw_sheets[imp_key]["mat"] if imp_key else np.zeros_like(Z_tot)

    # 투입계수 행렬: 총(A), 국산(Ad), 수입(Am)
    A_tot = Z_tot / X_safe[np.newaxis, :]
    A_dom = Z_dom / X_safe[np.newaxis, :]
    A_imp = Z_imp / X_safe[np.newaxis, :]

    # 레온티에프 역행렬 B = (I - Ad)^(-1) (한국은행 공식 생산유발계수 산식)
    I = np.eye(n)
    try:
        B_dom = np.linalg.inv(I - A_dom)
    except np.linalg.LinAlgError:
        B_dom = np.linalg.pinv(I - A_dom)

    va_ratio = np.clip(V / X_safe, 0.0, 1.0)
    # 부가가치유발계수 행렬 = diag(va_ratio) @ B_dom
    B_va = va_ratio[:, np.newaxis] * B_dom
    # 수입유발계수 행렬 = Am @ B_dom
    B_imp = A_imp @ B_dom

    # 영향력계수(후방연쇄) 및 감응도계수(전방연쇄) - 한국은행 공식 산식
    mean_b = np.mean(B_dom)
    bl = np.mean(B_dom, axis=0) / mean_b
    fl = np.mean(B_dom, axis=1) / mean_b

    # 국산화율 = 국산중간투입 / 총중간투입
    tot_inter = Z_tot.sum(axis=0)
    dom_inter = Z_dom.sum(axis=0)
    localization_rate = np.where(tot_inter > 0, dom_inter / tot_inter, 1.0)

    sheet_list = []
    for sname, p in raw_sheets.items():
        # 각 시트별 고유 행렬도 저장해 사용자가 시트를 바꾸며 탐색 가능하게 함
        s_mat = p["mat"]
        if "계수" in sname or "유발" in sname:
            # 이미 계수표인 시트 선택 시 해당 행렬 직접 활용
            s_B = s_mat
            s_A = A_dom
        else:
            s_X = p["X"] if p["X"] is not None else X_safe
            s_X_safe = np.where(s_X > 0, s_X, 1.0)
            s_A = s_mat / s_X_safe[np.newaxis, :]
            try:
                s_B = np.linalg.inv(I - s_A)
            except np.linalg.LinAlgError:
                s_B = np.linalg.pinv(I - s_A)

        s_mean = np.mean(s_B)
        s_bl = np.mean(s_B, axis=0) / s_mean if s_mean != 0 else bl
        s_fl = np.mean(s_B, axis=1) / s_mean if s_mean != 0 else fl

        CACHE[sname] = {
            "sheet_name": sname,
            "level_label": _detect_level(n, file_label),
            "unit": p["unit"],
            "n": n,
            "codes": p["codes"],
            "names": p["names"],
            "Z_tot": Z_tot,
            "Z_dom": Z_dom,
            "X": X,
            "V": V,
            "A_dom": A_dom,
            "A_tot": A_tot,
            "B_dom": B_dom if sname in (tot_key, dom_key) else s_B,
            "B_va": B_va,
            "B_imp": B_imp,
            "va_ratio": va_ratio,
            "loc_rate": localization_rate,
            "bl": bl if sname in (tot_key, dom_key) else s_bl,
            "fl": fl if sname in (tot_key, dom_key) else s_fl,
        }
        sheet_list.append(
            {
                "sheet_name": sname,
                "level_label": _detect_level(n, file_label),
                "n_sectors": n,
                "unit": p["unit"],
            }
        )

    # 기본 선택은 국산거래표(있을 경우) 또는 첫 번째 시트
    default_sheet = dom_key or base_key
    return json.dumps(
        {"sheets": sheet_list, "default_sheet": default_sheet},
        ensure_ascii=False,
    )


def get_sheet_analysis(sheet_name: str) -> str:
    d = CACHE[sheet_name]
    n = d["n"]
    sectors = []

    va_mult_col = np.sum(d["B_va"], axis=0)
    imp_mult_col = np.sum(d["B_imp"], axis=0)

    for i in range(n):
        bl_i = float(d["bl"][i])
        fl_i = float(d["fl"][i])
        if bl_i >= 1.0 and fl_i >= 1.0:
            cat, tag = "핵심기간산업", "core"
        elif bl_i >= 1.0 and fl_i < 1.0:
            cat, tag = "최종수요제조형", "final"
        elif bl_i < 1.0 and fl_i >= 1.0:
            cat, tag = "원시·기초소재형", "base"
        else:
            cat, tag = "독립·서비스형", "indep"

        sectors.append(
            {
                "index": i,
                "code": d["codes"][i],
                "name": d["names"][i],
                "output": round(float(d["X"][i]), 1),
                "va_ratio": round(float(d["va_ratio"][i] * 100), 2),
                "loc_rate": round(float(d["loc_rate"][i] * 100), 2),
                "bl": round(bl_i, 4),
                "fl": round(fl_i, 4),
                "va_mult": round(float(va_mult_col[i]), 4),
                "imp_mult": round(float(imp_mult_col[i]), 4),
                "cat": cat,
                "tag": tag,
            }
        )

    summary = {
        "level_label": d["level_label"],
        "n_sectors": n,
        "unit": d["unit"],
        "total_output": round(float(np.sum(d["X"])), 1),
        "total_va": round(float(np.sum(d["V"])), 1),
        "avg_prod_mult": round(float(np.mean(np.sum(d["B_dom"], axis=0))), 4),
        "top_bl_name": max(sectors, key=lambda x: x["bl"])["name"],
        "top_bl_val": max(sectors, key=lambda x: x["bl"])["bl"],
        "top_fl_name": max(sectors, key=lambda x: x["fl"])["name"],
        "top_fl_val": max(sectors, key=lambda x: x["fl"])["fl"],
    }

    return json.dumps({"summary": summary, "sectors": sectors}, ensure_ascii=False)


def run_demand_simulation(sheet_name: str, sector_idx: int, shock_val: float) -> str:
    d = CACHE[sheet_name]
    n = d["n"]

    dY = np.zeros(n)
    dY[sector_idx] = shock_val

    dX = d["B_dom"] @ dY
    dV = d["B_va"] @ dY
    dM = d["B_imp"] @ dY

    tot_dX = float(np.sum(dX))
    tot_dV = float(np.sum(dV))
    tot_dM = float(np.sum(dM))

    rows = []
    for i in range(n):
        rows.append(
            {
                "code": d["codes"][i],
                "name": d["names"][i],
                "a_dom": round(float(d["A_dom"][i, sector_idx]), 4),
                "b_dom": round(float(d["B_dom"][i, sector_idx]), 4),
                "dx": round(float(dX[i]), 2),
                "dv": round(float(dV[i]), 2),
                "dm": round(float(dM[i]), 2),
                "share": round(float(dX[i] / tot_dX * 100), 2) if tot_dX > 0 else 0.0,
            }
        )

    rows.sort(key=lambda x: x["dx"], reverse=True)

    return json.dumps(
        {
            "target": f"[{d['codes'][sector_idx]}] {d['names'][sector_idx]}",
            "shock": round(shock_val, 2),
            "unit": d["unit"],
            "tot_dx": round(tot_dX, 2),
            "tot_dv": round(tot_dV, 2),
            "tot_dm": round(tot_dM, 2),
            "mult": round(tot_dX / shock_val, 4) if shock_val > 0 else 0.0,
            "impacts": rows,
        },
        ensure_ascii=False,
    )


def get_sector_structure(sheet_name: str, sector_idx: int) -> str:
    d = CACHE[sheet_name]
    n = d["n"]

    inputs, outputs = [], []
    for i in range(n):
        inputs.append(
            {
                "code": d["codes"][i],
                "name": d["names"][i],
                "tot_amt": round(float(d["Z_tot"][i, sector_idx]), 1),
                "dom_amt": round(float(d["Z_dom"][i, sector_idx]), 1),
                "a_tot": round(float(d["A_tot"][i, sector_idx]), 4),
            }
        )
        outputs.append(
            {
                "code": d["codes"][i],
                "name": d["names"][i],
                "tot_amt": round(float(d["Z_tot"][sector_idx, i]), 1),
                "b_dom": round(float(d["B_dom"][sector_idx, i]), 4),
            }
        )

    inputs.sort(key=lambda x: x["tot_amt"], reverse=True)
    outputs.sort(key=lambda x: x["tot_amt"], reverse=True)

    return json.dumps(
        {
            "code": d["codes"][sector_idx],
            "name": d["names"][sector_idx],
            "unit": d["unit"],
            "output": round(float(d["X"][sector_idx]), 1),
            "va": round(float(d["V"][sector_idx]), 1),
            "va_ratio": round(float(d["va_ratio"][sector_idx] * 100), 2),
            "loc_rate": round(float(d["loc_rate"][sector_idx] * 100), 2),
            "bl": round(float(d["bl"][sector_idx]), 4),
            "fl": round(float(d["fl"][sector_idx]), 4),
            "top_inputs": inputs[:10],
            "top_outputs": outputs[:10],
        },
        ensure_ascii=False,
    )