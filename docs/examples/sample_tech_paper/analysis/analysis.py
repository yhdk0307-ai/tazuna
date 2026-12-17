"""見本「技術報告型」の数値と図を作る: 1 分値の全天日射から直達日射を推定する式の比較。

データ: BSRN パイエルヌ局 2016 年 6 月の 1 分値（pvlib の試験データ tests/data/bsrn-lr0100-pay0616.dat）。
pvlib のソースは `pip download pvlib --no-deps --no-binary :all:` で取れる（BSD-3 ライセンス）。
使い方: python analysis.py <pvlib のソースの tests/data> <図の出力先>  → 標準出力に数値（JSON）
"""
import json, sys, time, warnings
import numpy as np, pandas as pd, pvlib
from scipy.optimize import least_squares
import matplotlib; matplotlib.use("Agg"); import matplotlib.pyplot as plt
import matplotlib.dates as md
from matplotlib.patches import Patch
warnings.filterwarnings("ignore")
DATA, OUT = sys.argv[1], sys.argv[2]
LAT, LON, ALT = 46.815, 6.944, 491

df, _ = pvlib.iotools.read_bsrn(f"{DATA}/bsrn-lr0100-pay0616.dat")
sp = pvlib.location.Location(LAT, LON, altitude=ALT).get_solarposition(df.index - pd.Timedelta("30s"))
df["zen"] = sp.zenith.values
df["E0"] = pvlib.irradiance.get_extra_radiation(df.index).values
mu = np.cos(np.radians(df.zen))
df["kt"] = df.ghi / (df.E0 * mu)
# 品質の確認: 天頂角 80° 未満・全天 50 W/m² 以上・3 成分の閉じ（全天 ÷（直達 cos z ＋ 散乱）が 0.92〜1.08）・kt 0.02〜1.2
day = (df.zen < 80) & df[["ghi", "dni", "dhi"]].notna().all(axis=1)
ratio = df.ghi / (df.dni * mu + df.dhi)
ok = day & (df.ghi > 50) & ratio.between(0.92, 1.08) & df.kt.between(0.02, 1.2) & (df.dhi <= df.ghi * 1.05)
# BRL の入力: ψ（前後 1 分の kt の平均）・K_T（その日の晴れ具合）・AST（見かけの太陽時。均時差は省く）・α（太陽高度）
ktc = df.kt.where((df.zen < 85) & df.ghi.notna())
df["psi"] = (ktc.shift(1) + ktc.shift(-1)) / 2
z85 = df[df.zen < 85]
KT = z85.groupby(z85.index.date).apply(lambda g: g.ghi.sum() / (g.E0 * np.cos(np.radians(g.zen))).sum())
df["KT"] = [KT.get(t.date(), np.nan) for t in df.index]
df["ast"] = df.index.hour + df.index.minute / 60 + LON / 15
df["vi"] = ktc.rolling(11, center=True).std()
x = df[ok].copy()
x["kd"] = (x.dhi / x.ghi).clip(0, 1)
x["day"] = x.index.day
x = x.dropna(subset=["psi", "KT", "vi"])
tr, te = x[x.day % 2 == 1], x[x.day % 2 == 0]

def erbs(kt):
    return np.where(kt <= 0.22, 1 - 0.09 * kt, np.where(kt <= 0.80, 0.9511 - 0.1604 * kt + 4.388 * kt**2 - 16.638 * kt**3 + 12.336 * kt**4, 0.165))
def erbs_p(p, kt):
    return np.where(kt <= 0.22, 1 - p[0] * kt, np.where(kt <= 0.80, p[1] + p[2] * kt + p[3] * kt**2 + p[4] * kt**3 + p[5] * kt**4, p[6]))
def logit(X, p):
    return 1 / (1 + np.exp(X @ p))
X_brl = lambda t: np.column_stack([np.ones(len(t)), t.kt, t.ast, 90 - t.zen, t.KT, t.psi])
X_kt = lambda t: np.column_stack([np.ones(len(t)), t.kt])
X_mu = lambda t: np.column_stack([np.ones(len(t)), t.kt, np.cos(np.radians(t.zen))])
X_vi = lambda t: np.column_stack([np.ones(len(t)), t.kt, 90 - t.zen, t.KT, t.psi, t.vi])
def fit_logit(X, n):
    return least_squares(lambda p: logit(X(tr), p) - tr.kd, np.r_[-5, 8, np.zeros(n - 2)]).x
t0 = time.perf_counter()
p_brl = fit_logit(X_brl, 6)
t_fit = time.perf_counter() - t0
p_erbs = least_squares(lambda p: erbs_p(p, tr.kt) - tr.kd, [0.09, 0.9511, -0.1604, 4.388, -16.638, 12.336, 0.165]).x
p_kt, p_mu, p_vi = fit_logit(X_kt, 2), fit_logit(X_mu, 3), fit_logit(X_vi, 6)
t0 = time.perf_counter(); logit(X_brl(te), p_brl); t_pred = time.perf_counter() - t0

mu_te = np.cos(np.radians(te.zen))
dni = lambda kd: np.clip(te.ghi * (1 - kd) / mu_te, 0, None)
est = {
    "erbs": dni(erbs(te.kt)), "erbs_refit": dni(erbs_p(p_erbs, te.kt)), "brl": dni(logit(X_brl(te), p_brl)),
    "logit_kt": dni(logit(X_kt(te), p_kt)), "logit_mu": dni(logit(X_mu(te), p_mu)), "brl_vi": dni(logit(X_vi(te), p_vi)),
    "disc": pvlib.irradiance.disc(te.ghi, te.zen, te.index)["dni"].clip(lower=0),
}
m = te.dni.mean()
H = pd.DataFrame({"dni": te.dni, **est}).resample("1h").mean().dropna()
D = pd.DataFrame({"dni": te.dni, **est}).resample("1D").sum() / 60 / 1000
res = {"n_all": len(df), "n_day": int(day.sum()), "n_ok": int(ok.sum()), "n_closure_fail": int((day & (df.ghi > 50) & ~ratio.between(0.92, 1.08)).sum()),
       "n_train": len(tr), "n_test": len(te), "mean_dni_test": m, "t_fit_s": t_fit, "t_pred_s": t_pred,
       "p_brl": list(p_brl), "p_erbs": list(p_erbs), "metrics": {}}
for k, e in est.items():
    d = e - te.dni; dh = H[k] - H.dni
    res["metrics"][k] = {"mbe_pct": d.mean() / m * 100, "rmse_pct": np.sqrt((d**2).mean()) / m * 100, "rmse_w": np.sqrt((d**2).mean()),
                         "rmse_h_pct": np.sqrt((dh**2).mean()) / H.dni.mean() * 100, "sum_kwh": D[k].sum()}
res["sum_meas_kwh"] = D.dni.sum()
dd = x.groupby("day").agg(ghi=("ghi", "sum"), dni=("dni", "sum")) / 60 / 1000
res["daily_ghi"] = {"mean": dd.ghi.mean(), "min": dd.ghi.min(), "max": dd.ghi.max()}
bins = pd.cut(te.kt, [0, .3, .5, .7, .8, 1.25], labels=["〜0.3", "0.3〜0.5", "0.5〜0.7", "0.7〜0.8", "0.8〜"])
r = pd.DataFrame({k: (est[k] - te.dni) ** 2 for k in ["erbs", "erbs_refit", "brl"]}).groupby(bins).mean() ** 0.5
res["rmse_by_kt"] = {str(i): {k: float(v) for k, v in row.items()} for i, row in r.iterrows()}
res["n_by_kt"] = {str(k): int(v) for k, v in bins.value_counts().sort_index().items()}

# ---- 図（モノトーン＋アクセント 1 色）
# 論文の書式（SciencePlots の science 相当・追加の部品なし）: 太い黒の外枠・内向きの目盛り・罫線なし
plt.rcParams.update({"font.family": "IPAGothic", "mathtext.fontset": "cm", "font.size": 11, "axes.linewidth": 1.3, "axes.edgecolor": "#000",
                     "axes.spines.top": True, "axes.spines.right": True, "axes.grid": False,
                     "xtick.direction": "in", "ytick.direction": "in", "xtick.top": True, "ytick.right": True,
                     "xtick.major.width": 1.0, "ytick.major.width": 1.0, "xtick.minor.visible": True, "ytick.minor.visible": True,
                     "xtick.color": "#000", "ytick.color": "#000", "legend.frameon": False, "savefig.dpi": 200})
INK, GR, LG, AC = "#222", "#9a9a9a", "#c8c8c8", "#2f6db5"
def save(fig, name):
    fig.tight_layout(); fig.savefig(f"{OUT}/{name}"); plt.close(fig)
fig, ax = plt.subplots(figsize=(7.2, 3.4))
ax.bar(dd.index, dd.ghi, color=[AC if k % 2 == 0 else LG for k in dd.index], width=0.75)
ax.plot(dd.index, dd.dni, "_", color=INK, ms=9, mew=2)
ax.set_xlabel("6 月の日"); ax.set_ylabel("日積算（kWh/m²）"); ax.set_xticks([1, 5, 10, 15, 20, 25, 30])
ax.legend(handles=[Patch(color=LG, label="全天（決める日・奇数日）"), Patch(color=AC, label="全天（確かめる日・偶数日）"),
                   plt.Line2D([], [], ls="", marker="_", color=INK, ms=9, mew=2, label="直達（法線面）")], fontsize=8.5, ncol=3, loc="upper center", bbox_to_anchor=(0.5, 1.16))
save(fig, "daily.png")
fig, ax = plt.subplots(figsize=(7.2, 4.2))
s = x.sample(6000, random_state=1); ax.plot(s.kt, s.kd, ".", ms=1.6, color=LG, label="実測（1 分値・6000 点を抜粋）")
k = np.linspace(0.02, 1.1, 400)
ax.plot(k, erbs(k), "-", color=INK, lw=1.6, label="Erbs（係数は文献のまま）"); ax.plot(k, erbs_p(p_erbs, k), "--", color=GR, lw=1.6, label="Erbs の形で係数を決め直し")
ax.set_xlabel("晴れ具合 $k_t$（全天 ÷ 大気外）"); ax.set_ylabel("散乱の割合 $k_d$"); ax.set_xlim(0, 1.1); ax.set_ylim(0, 1.05); ax.legend(fontsize=9, loc="lower left")
save(fig, "kd_kt.png")
fig, axs = plt.subplots(1, 2, figsize=(7.4, 3.7), sharey=True)
s = te.sample(5000, random_state=2).index
for ax, (c, t, col) in zip(axs, [("erbs", "Erbs（前回）", GR), ("brl", "BRL（今回）", AC)]):
    ax.plot(te.dni[s], est[c][s], ".", ms=1.5, color=col, alpha=.6); ax.plot([0, 1000], [0, 1000], color=INK, lw=0.8)
    ax.set_xlim(0, 1000); ax.set_ylim(0, 1000); ax.set_aspect("equal"); ax.set_title(t, fontsize=11); ax.set_xlabel("実測の直達（W/m²）")
axs[0].set_ylabel("推定した直達（W/m²）"); save(fig, "scatter.png")
fig, ax = plt.subplots(figsize=(7.2, 3.6)); w = 0.26; xs = np.arange(len(r))
for i, (c, l, col) in enumerate([("erbs", "Erbs（前回）", LG), ("erbs_refit", "Erbs 決め直し", GR), ("brl", "BRL（今回）", AC)]):
    ax.bar(xs + (i - 1) * w, r[c], w, color=col, label=l)
ax.set_xticks(xs); ax.set_xticklabels(r.index); ax.set_xlabel("晴れ具合 $k_t$ の区間"); ax.set_ylabel("直達の RMSE（W/m²）"); ax.legend(fontsize=9)
save(fig, "err_bin.png")
v = te.groupby(te.index.day).apply(lambda g: g.dni.diff().abs().mean()); dsel = int(v.idxmax())
g = te[(te.index.day == dsel) & (te.index.hour >= 9) & ((te.index.hour < 11) | ((te.index.hour == 11) & (te.index.minute <= 30)))]
t = g.index.tz_convert("Etc/GMT-1")
fig, ax = plt.subplots(figsize=(7.2, 3.4))
ax.plot(t, g.dni, color=INK, lw=1.4, label="実測"); ax.plot(t, est["erbs"][g.index], color=LG, lw=0.9, label="Erbs（前回）"); ax.plot(t, est["brl"][g.index], color=AC, lw=0.9, label="BRL（今回）")
ax.xaxis.set_major_formatter(md.DateFormatter("%H:%M", tz=t.tz)); ax.set_ylabel("直達（W/m²）"); ax.set_xlabel(f"6 月 {dsel} 日（標準時 UTC+1）")
ax.legend(fontsize=9, ncol=3, loc="upper center", bbox_to_anchor=(0.5, 1.14)); save(fig, "day.png")
res["example_day"] = dsel
print(json.dumps(res, ensure_ascii=False, indent=1, default=float))
