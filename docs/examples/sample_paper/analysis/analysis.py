"""見本「論文型」の数値と図を作る: 系統連系インバータの効率を Sandia 式で表す。

データ: 定格 333 kW の系統連系インバータの試験 126 点（pvlib の試験データ tests/data/inverter_fit_snl_meas.csv）と、
年間発電量の計算に使う TMY3（pvlib/data/723170TYA.CSV）。
pvlib のソースは `pip download pvlib --no-deps --no-binary :all:` で取れる（BSD-3 ライセンス）。
使い方: python analysis.py <pvlib のソースのフォルダ> <図の出力先>  → 標準出力に数値（JSON）
"""
import json, sys, warnings
import numpy as np, pandas as pd, pvlib
from pvlib import inverter
import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
warnings.filterwarnings("ignore")
SRC, OUT = sys.argv[1], sys.argv[2]
PACO = 333000.0
d = pd.read_csv(f"{SRC}/tests/data/inverter_fit_snl_meas.csv")
d["pdc"] = d.ac_power / d.efficiency
d["rep"] = d.groupby(["dc_voltage_level", "fraction_of_rated_power"]).cumcount()
tr, te = d[d.rep < 4], d[d.rep >= 4]
P2 = inverter.fit_sandia(tr.ac_power, tr.pdc, tr.dc_voltage, tr.dc_voltage_level, PACO, 1.0)
P1 = dict(P2); P1.update(C1=0.0, C2=0.0, C3=0.0)
eta0 = (tr.ac_power / tr.pdc).mean()
pred = {"M0": lambda x: eta0 * x.pdc, "M1": lambda x: inverter.sandia(x.dc_voltage, x.pdc, P1), "M2": lambda x: inverter.sandia(x.dc_voltage, x.pdc, P2)}
def metr(x, m):
    yh = pred[m](x); e = (yh / x.pdc - x.efficiency) * 100
    return {"rmse_pt": float(np.sqrt((e**2).mean())), "max_pt": float(e.abs().max()), "rmse_kw": float(np.sqrt(((yh - x.ac_power) ** 2).mean()) / 1e3)}
res = {"n": len(d), "n_train": len(tr), "n_test": len(te), "eta0": eta0, "P2": {k: float(v) for k, v in P2.items()},
       "test": {m: metr(te, m) for m in pred},
       "by_voltage": {lv: {m: metr(x, m)["rmse_pt"] for m in pred} for lv, x in te.groupby("dc_voltage_level")},
       "by_power": {str(fr): {m: metr(x, m)["rmse_pt"] for m in pred} for fr, x in te.groupby("fraction_of_rated_power")},
       "volts": d.groupby("dc_voltage_level").dc_voltage.mean().to_dict(),
       "eff_mean": {f"{lv}_{fr}": v for (lv, fr), v in d.groupby(["dc_voltage_level", "fraction_of_rated_power"]).efficiency.mean().items()},
       "eff_std_pt": {f"{lv}_{fr}": v * 100 for (lv, fr), v in d.groupby(["dc_voltage_level", "fraction_of_rated_power"]).efficiency.std().items()}}
w = {0.1: .04, 0.2: .05, 0.3: .12, 0.5: .21, 0.75: .53, 1.0: .05}
res["cec"] = {lv: sum(w[k] * x.groupby("fraction_of_rated_power").efficiency.mean()[k] for k in w) for lv, x in d.groupby("dc_voltage_level")}
# 年間発電量: Greensboro の TMY3・南向き 25°・直流 412 kW（PVWatts の式）。係数は全 126 点で決め直す
Pall = inverter.fit_sandia(d.ac_power, d.pdc, d.dc_voltage, d.dc_voltage_level, PACO, 1.0)
tmy, meta = pvlib.iotools.read_tmy3(f"{SRC}/pvlib/data/723170TYA.CSV", map_variables=True); tmy.index = tmy.index.as_unit("ns")
sp = pvlib.location.Location(meta["latitude"], meta["longitude"], altitude=meta["altitude"]).get_solarposition(tmy.index - pd.Timedelta("30min")); sp.index = tmy.index
poa = pvlib.irradiance.get_total_irradiance(25, 180, sp.apparent_zenith, sp.azimuth, tmy.dni, tmy.ghi, tmy.dhi)
tc = pvlib.temperature.sapm_cell(poa.poa_global, tmy.temp_air, tmy.wind_speed, -3.56, -0.075, 3)
pdc = pvlib.pvsystem.pvwatts_dc(poa.poa_global, tc, 1.2 * Pall["Pdco"], -0.004).clip(lower=0)
eta_all = (d.ac_power / d.pdc).mean()
res["annual"] = {"pdc_mwh": pdc.sum() / 1e6, "dc_kw": 1.2 * Pall["Pdco"] / 1e3, "const_mwh": (eta_all * pdc).clip(upper=PACO).sum() / 1e6,
                 "sandia_mwh": {lv: inverter.sandia(pd.Series(v, index=pdc.index), pdc, Pall).clip(lower=0).sum() / 1e6 for lv, v in res["volts"].items()},
                 "site": meta.get("Name")}
# ---- 図
# 論文の書式（SciencePlots の science 相当・追加の部品なし）: 太い黒の外枠・内向きの目盛り・罫線なし
plt.rcParams.update({"font.family": "IPAGothic", "font.size": 11, "axes.linewidth": 1.3, "axes.edgecolor": "#000",
                     "axes.spines.top": True, "axes.spines.right": True, "axes.grid": False,
                     "xtick.direction": "in", "ytick.direction": "in", "xtick.top": True, "ytick.right": True,
                     "xtick.major.width": 1.0, "ytick.major.width": 1.0, "xtick.minor.visible": True, "ytick.minor.visible": True,
                     "xtick.color": "#000", "ytick.color": "#000", "legend.frameon": False, "savefig.dpi": 200})
INK, GR, LG, AC = "#222", "#9a9a9a", "#c8c8c8", "#2f6db5"
V = {"Vmin": (INK, "s"), "Vnom": (GR, "o"), "Vmax": (AC, "^")}
fig, ax = plt.subplots(figsize=(7.2, 4.2))
for lv, (c, mk) in V.items():
    x = d[d.dc_voltage_level == lv]; v = res["volts"][lv]; lab = f"{v:.0f} V"
    ax.plot(x.ac_power / PACO * 100, x.efficiency * 100, mk, ms=4.5, color=c, mfc="none", mew=1, label=f"実測 {lab}")
    p = np.linspace(8e3, 338e3, 300); ac = inverter.sandia(pd.Series(v, index=range(300)), pd.Series(p), P2)
    ax.plot(ac / PACO * 100, ac / p * 100, "-", color=c, lw=1.6, label=f"Sandia 式 {lab}")
ax.axhline(eta0 * 100, color=LG, lw=1.2, ls="--"); ax.text(103, eta0 * 100 + 0.12, "効率一定", va="bottom", fontsize=9, color=GR)
ax.set_xlim(0, 112); ax.set_ylim(92.5, 98.6); ax.set_xlabel("交流出力（定格の %）"); ax.set_ylabel("効率（%）"); ax.legend(ncol=2, fontsize=8.5, loc="lower right")
fig.tight_layout(); fig.savefig(f"{OUT}/eff_curve.png"); plt.close(fig)
fig, ax = plt.subplots(figsize=(7.2, 3.8))
for m, off, lab, col in [("M0", -2.2, "効率一定", LG), ("M1", 0, "Sandia 式（電圧の項なし）", GR), ("M2", 2.2, "Sandia 式", AC)]:
    ax.plot(te.fraction_of_rated_power * 100 + off, (pred[m](te) / te.pdc - te.efficiency) * 100, "o", ms=3.5, color=col, label=lab)
ax.axhline(0, color=INK, lw=0.8); ax.set_xlabel("出力の段（定格の %）"); ax.set_ylabel("効率の差（ポイント）\n推定 − 実測")
ax.set_xticks([10, 20, 30, 50, 75, 100]); ax.legend(fontsize=9, loc="upper right")
fig.tight_layout(); fig.savefig(f"{OUT}/residual.png"); plt.close(fig)
print(json.dumps(res, ensure_ascii=False, indent=1, default=float))
