import argparse
import csv
import json
import math
import os
import struct
import time
from collections import defaultdict

import numpy as np
from scipy.sparse import coo_matrix, csgraph
from scipy.spatial import cKDTree

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", ".."))
M777_1_GLB = os.path.join(ROOT_DIR, "packages", "shared", "towers", "Artillery", "M777_1.glb")
M777_1_CAD_TRAY_GLB = os.path.join(
    ROOT_DIR, "packages", "shared", "towers", "Artillery", "draft_m777_1_added_parts_check", "M777_1_cad_tray_fix.glb"
)
M777_1_RAISED_GLB = M777_1_CAD_TRAY_GLB
SCR = r"C:\Users\admin\.gemini\antigravity\brain\305ee792-14aa-4bda-b500-ed8d8d345ebb\scratch\m777_1_partition"

# Confirmed & derived tray/elevation constants (all distances in model units; DH=0.0 original unraised height)
L_MODEL = 0.0740
DH = 0.0
DY_LIFT = 0.0
CHAMBER_OVERLAP = 0.0

# Small mechanical part selectors carved out of the main component via bounded multi-source geodesic growth.
# Frames:
#   "model":   model XYZ
#   "bore":    (s, lat, vert) relative to barrel PCA axis
#   "azimuth": (rho, ang_deg, y) around fitted azimuth rack axis
SELECTORS = {
    "rack": {
        "frame": "azimuth",
        "bound": {"rho": [0.106, 0.120], "ang_deg": [-104.0, -54.0], "y": [0.021, 0.034]},
        "seed": {"rho": [0.1085, 0.1175], "ang_deg": [-96.5, -58.5], "y": [0.0225, 0.0315]},
    },
    "pinion": {
        "frame": "model",
        "bound": {"x": [0.042, 0.078], "y": [0.022, 0.039], "z": [-0.262, -0.224]},
        "seed_cyl": {"cx": 0.05973, "cz": -0.24631, "r": [0.0, 0.0135], "y": [0.024, 0.0355]},
    },
    "traverse_handwheel": {
        "frame": "model",
        "bound": {"x": [0.072, 0.100], "y": [0.050, 0.138], "z": [-0.260, -0.175]},
        "seed": {"x": [0.075, 0.096], "y": [0.056, 0.132], "z": [-0.254, -0.182]},
    },
    "traverse_shaft": {
        "frame": "model",
        "bound": {"x": [0.040, 0.076], "y": [0.0355, 0.115], "z": [-0.264, -0.190]},
        "seed": {"x": [0.044, 0.072], "y": [0.037, 0.110], "z": [-0.260, -0.202]},
    },
    "elevation_handwheel_top": {
        "frame": "model",
        "bound": {"x": [-0.036, 0.016], "y": [0.136, 0.182], "z": [-0.172, -0.124]},
        "seed": {"x": [-0.032, 0.008], "y": [0.142, 0.176], "z": [-0.168, -0.130]},
    },
    "loading_tray": {
        "frame": "bore",
        # Updated for CAD-fixed M777_1 geometry (DH=0.0, L_MODEL=0.0740, CHAMBER_OVERLAP=0.0):
        # LOADING spans s=[-0.7000..-0.6260] (strictly flush ahead of chamber mouth at -0.6245),
        # |lat|<=0.0140, vert=[-0.0130..+0.0020] centered at vert_mid=-0.0108.
        "bound": {"s": [-0.704, -0.622], "lat": [-0.022, 0.022], "vert": [-0.018, 0.015]},
        "seed": {"s": [-0.698, -0.628], "lat": [-0.014, 0.014], "vert": [-0.014, 0.004]},
        "flat_plate_min_abs_ev": 0.40,
        "unraised_fallback": {
            "frame": "bore",
            "bound": {"s": [-0.682, -0.610], "lat": [0.009, 0.056], "vert": [-0.010, 0.056]},
            "seed": {"s": [-0.674, -0.618], "lat": [0.018, 0.048], "vert": [0.018, 0.048]},
            "flat_plate_min_abs_ev": 0.40,
        },
    },
    "breech_cover": {
        "frame": "model",
        "bound": {"x": [-0.026, 0.036], "y": [0.068, 0.138], "z": [-0.205, -0.138]},
        "seed": {"x": [-0.018, 0.032], "y": [0.074, 0.128], "z": [-0.198, -0.156]},
    },
    "sight_left": {
        "frame": "model",
        "bound": {"x": [0.074, 0.146], "y": [0.112, 0.195], "z": [-0.175, -0.070]},
        "seed": {"x": [0.085, 0.140], "y": [0.120, 0.175], "z": [-0.160, -0.085]},
    },
    "sight_right": {
        "frame": "model",
        "bound": {"x": [-0.132, -0.068], "y": [0.115, 0.172], "z": [-0.175, -0.070]},
        "seed": {"x": [-0.125, -0.078], "y": [0.125, 0.165], "z": [-0.155, -0.090]},
    },
}

REGION_COLORS = {
    "barrel_group": "#d62728",
    "breech": "#ff7f0e",
    "cradle": "#2ca02c",
    "upper_carriage": "#bcbd22",
    "base_disc": "#9467bd",
    "wheels": "#30343a",
    "front_legs": "#e377c2",
    "rear_trails": "#1f77b4",
    "rack": "#00ced1",
    "pinion": "#ff1493",
    "traverse_handwheel": "#ffd700",
    "traverse_shaft": "#ff8c00",
    "elevation_handwheel_top": "#7fff00",
    "loading_tray": "#00fa9a",
    "breech_cover": "#4b0082",
    "sight_left": "#1e90ff",
    "sight_right": "#00bfff",
    "loose_0": "#ff00ff",
    "loose_1": "#ff69b4",
    "loose_2": "#ba55d3",
    "loose_3": "#da70d6",
}


def hex_to_rgba(h):
    h = h.lstrip("#")
    return [int(h[0:2], 16) / 255.0, int(h[2:4], 16) / 255.0, int(h[4:6], 16) / 255.0, 1.0]


def _quat_to_mat3(q):
    x, y, z, w = [float(v) for v in q]
    return np.array([
        [1 - 2*(y*y + z*z), 2*(x*y - z*w),     2*(x*z + y*w)],
        [2*(x*y + z*w),     1 - 2*(x*x + z*z), 2*(y*z - x*w)],
        [2*(x*z - y*w),     2*(y*z + x*w),     1 - 2*(x*x + y*y)],
    ], dtype=np.float64)


def _sample_anim_channel(times, vals, t, is_quat=False):
    if t <= times[0]:
        return vals[0].copy()
    if t >= times[-1]:
        return vals[-1].copy()
    hi = int(np.searchsorted(times, t, side="right"))
    lo = max(0, hi - 1)
    u = float(t - times[lo]) / max(1e-12, float(times[hi] - times[lo]))
    v = (1.0 - u) * vals[lo] + u * vals[hi]
    if is_quat:
        nrm = float(np.linalg.norm(v))
        if nrm > 1e-12:
            v = v / nrm
    return v


def read_glb_raw(path, tray_pose="lifted"):
    with open(path, "rb") as f:
        data = f.read()
    json_len = struct.unpack_from("<I", data, 12)[0]
    gltf = json.loads(data[20 : 20 + json_len].decode("utf-8"))
    bin_start = 20 + json_len + 8

    def get_acc(i):
        acc = gltf["accessors"][i]
        bv = gltf["bufferViews"][acc["bufferView"]]
        off = bin_start + bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
        dt = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}[
            acc["componentType"]
        ]
        nc = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[acc["type"]]
        arr = np.frombuffer(data, dtype=dt, count=acc["count"] * nc, offset=off).copy()
        return arr.reshape(acc["count"], nc) if nc > 1 else arr

    images_raw = []
    for img in gltf.get("images", []):
        bv = gltf["bufferViews"][img["bufferView"]]
        off = bin_start + bv.get("byteOffset", 0)
        images_raw.append(data[off : off + bv["byteLength"]])

    # Fast single-mesh path for original M777_1.glb
    if len(gltf.get("meshes", [])) == 1 and len(gltf.get("nodes", [])) <= 1:
        prim = gltf["meshes"][0]["primitives"][0]
        pos = get_acc(prim["attributes"]["POSITION"]).astype(np.float32)
        norm = get_acc(prim["attributes"]["NORMAL"]).astype(np.float32)
        uv = get_acc(prim["attributes"]["TEXCOORD_0"]).astype(np.float32)
        idx = get_acc(prim["indices"]).astype(np.uint32).reshape(-1, 3)
        return pos, norm, uv, idx, images_raw, None

    # Multi-node GLB path (e.g. M777_1_cad_tray_fix.glb): evaluate animation pose & merge nodes
    pose_t = {"stowed": 0.0, "mid": 1.25, "loading": 1.95, "lifted": 1.95, "low": 1.95}.get(tray_pose, 1.95)
    node_trs = {}
    for ni, nd in enumerate(gltf.get("nodes", [])):
        node_trs[ni] = [
            np.array(nd.get("translation", [0.0, 0.0, 0.0]), dtype=np.float64),
            np.array(nd.get("rotation", [0.0, 0.0, 0.0, 1.0]), dtype=np.float64),
        ]
    for anim in gltf.get("animations", []):
        for ch in anim.get("channels", []):
            samp = anim["samplers"][ch["sampler"]]
            ts = get_acc(samp["input"]).astype(np.float64)
            vs = get_acc(samp["output"]).astype(np.float64)
            nid = ch["target"]["node"]
            pth = ch["target"]["path"]
            if pth == "translation":
                node_trs[nid][0] = _sample_anim_channel(ts, vs, pose_t, is_quat=False)
            elif pth == "rotation":
                node_trs[nid][1] = _sample_anim_channel(ts, vs, pose_t, is_quat=True)

    # Build world transforms
    nodes = gltf.get("nodes", [])
    parent_map = {}
    for ni, nd in enumerate(nodes):
        for ch in nd.get("children", []):
            parent_map[ch] = ni

    def world_mat(ni):
        M = np.eye(4, dtype=np.float64)
        cur = ni
        chain = []
        while cur is not None:
            chain.append(cur)
            cur = parent_map.get(cur)
        for k in reversed(chain):
            tr, q = node_trs[k]
            Mk = np.eye(4, dtype=np.float64)
            Mk[:3, :3] = _quat_to_mat3(q)
            Mk[:3, 3] = tr
            M = M @ Mk
        return M

    pos_list, norm_list, uv_list, idx_list, tri_node_list = [], [], [], [], []
    v_off = 0
    for ni, nd in enumerate(nodes):
        if "mesh" not in nd:
            continue
        nd_name = nd.get("name", f"node_{ni}")
        M = world_mat(ni)
        R = M[:3, :3]
        tvec = M[:3, 3]
        for prim in gltf["meshes"][nd["mesh"]]["primitives"]:
            p = get_acc(prim["attributes"]["POSITION"]).astype(np.float64)
            n = get_acc(prim["attributes"]["NORMAL"]).astype(np.float64)
            p_w = (p @ R.T + tvec[None, :]).astype(np.float32)
            n_w = (n @ R.T).astype(np.float32)
            u = get_acc(prim["attributes"]["TEXCOORD_0"]).astype(np.float32) if "TEXCOORD_0" in prim["attributes"] else np.zeros((len(p_w), 2), dtype=np.float32)
            tri = get_acc(prim["indices"]).astype(np.uint32).reshape(-1, 3) + v_off
            pos_list.append(p_w)
            norm_list.append(n_w)
            uv_list.append(u)
            idx_list.append(tri)
            tri_node_list.extend([nd_name] * len(tri))
            v_off += len(p_w)
    return np.vstack(pos_list), np.vstack(norm_list), np.vstack(uv_list), np.vstack(idx_list), images_raw, tri_node_list


def kasa_circle_fit(x, z):
    A = np.column_stack([2.0 * x, 2.0 * z, np.ones_like(x)])
    b = x * x + z * z
    sol, _, _, _ = np.linalg.lstsq(A, b, rcond=None)
    cx, cz, c0 = sol
    r = math.sqrt(max(0.0, float(c0 + cx * cx + cz * cz)))
    res = np.hypot(x - cx, z - cz) - r
    return float(cx), float(cz), float(r), float(np.sqrt(np.mean(res * res)))


def concentric_circle_fit(xt, zt, xr, zr):
    """Shared center (cx, cz) with separate tip and root radii."""
    nt, nr = len(xt), len(xr)
    x = np.r_[xt, xr]
    z = np.r_[zt, zr]
    is_t = np.r_[np.ones(nt), np.zeros(nr)]
    is_r = 1.0 - is_t
    A = np.column_stack([2.0 * x, 2.0 * z, is_t, is_r])
    b = x * x + z * z
    sol, _, _, _ = np.linalg.lstsq(A, b, rcond=None)
    cx, cz, ct, cr = sol
    rt = math.sqrt(max(0.0, float(ct + cx * cx + cz * cz)))
    rr = math.sqrt(max(0.0, float(cr + cx * cx + cz * cz)))
    res_t = np.hypot(xt - cx, zt - cz) - rt
    res_r = np.hypot(xr - cx, zr - cz) - rr
    rms = math.sqrt(float(np.mean(np.r_[res_t, res_r] ** 2)))
    return float(cx), float(cz), float(rt), float(rr), float(rms)


def analyze_toothed_band(pts, cx0, cz0, outward=True, n_bins=3600, min_lag=8, max_lag=240):
    dx = pts[:, 0] - cx0
    dz = pts[:, 2] - cz0
    rho = np.hypot(dx, dz)
    theta = np.mod(np.degrees(np.arctan2(dz, dx)), 360.0)
    bin_deg = 360.0 / n_bins
    bins = np.clip((theta / bin_deg).astype(np.int32), 0, n_bins - 1)

    prof = np.full(n_bins, -np.inf if outward else np.inf, dtype=np.float64)
    if outward:
        np.maximum.at(prof, bins, rho)
    else:
        np.minimum.at(prof, bins, rho)
    valid_bins = np.where(np.isfinite(prof))[0]
    if len(valid_bins) < 30:
        return None

    gaps = np.diff(np.r_[valid_bins, valid_bins[0] + n_bins])
    max_gap_i = int(np.argmax(gaps))
    arc_start_bin = int(valid_bins[(max_gap_i + 1) % len(valid_bins)])
    arc_len = int(n_bins - gaps[max_gap_i] + 1)
    arc_idx = (np.arange(arc_len) + arc_start_bin) % n_bins
    arc_prof = prof[arc_idx].copy()
    arc_ok = np.isfinite(arc_prof)
    if arc_ok.sum() < 20:
        return None
    if not np.all(arc_ok):
        xi = np.arange(arc_len)
        arc_prof = np.interp(xi, xi[arc_ok], arc_prof[arc_ok])

    k_sm = max(9, min(61, (arc_len // 12) | 1))
    kernel = np.ones(k_sm) / k_sm
    trend = np.convolve(np.pad(arc_prof, k_sm // 2, mode="edge"), kernel, mode="valid")
    det = arc_prof - trend if outward else trend - arc_prof

    det_z = det - np.mean(det)
    ac = np.correlate(det_z, det_z, mode="full")[len(det_z) - 1 :]
    if ac[0] <= 0:
        return None
    ac = ac / ac[0]
    hi_lag = min(max_lag, len(ac) // 2)
    if hi_lag <= min_lag + 2:
        return None
    best_lag = int(np.argmax(ac[min_lag:hi_lag]) + min_lag)
    ac_peak = float(ac[best_lag])

    min_sep = max(3, int(round(0.6 * best_lag)))
    amp_thresh = max(0.0002, 0.25 * float(np.percentile(det, 95)))
    cand = [i for i in range(1, len(det) - 1) if det[i] >= det[i - 1] and det[i] >= det[i + 1] and det[i] > amp_thresh]
    peaks = []
    for idx_c in sorted(cand, key=lambda k: -det[k]):
        if all(abs(idx_c - p) >= min_sep for p in peaks):
            peaks.append(idx_c)
    peaks.sort()
    if len(peaks) < 3:
        return None

    tip_pts = []
    root_pts = []
    root_radii = []
    for p_i in peaks:
        b0 = int(arc_idx[p_i])
        near_bins = [(b0 + d_b) % n_bins for d_b in range(-1, 2)]
        mask_p = np.isin(bins, near_bins)
        if not np.any(mask_p):
            continue
        sub = pts[mask_p]
        sub_r = rho[mask_p]
        best_j = int(np.argmax(sub_r) if outward else np.argmin(sub_r))
        tip_pts.append(sub[best_j])
    for i in range(len(peaks) - 1):
        mid = (peaks[i] + peaks[i + 1]) // 2
        w0 = max(0, mid - 2)
        w1 = min(len(arc_prof), mid + 3)
        root_radii.append(float(np.min(arc_prof[w0:w1]) if outward else np.max(arc_prof[w0:w1])))
        b0 = int(arc_idx[mid])
        near_bins = [(b0 + d_b) % n_bins for d_b in range(-2, 3)]
        mask_r = np.isin(bins, near_bins)
        if np.any(mask_r):
            sub_r = pts[mask_r]
            sub_rr = rho[mask_r]
            best_j = int(np.argmin(sub_rr) if outward else np.argmax(sub_rr))
            root_pts.append(sub_r[best_j])

    tip_pts = np.asarray(tip_pts, dtype=np.float64)
    root_pts = np.asarray(root_pts, dtype=np.float64) if root_pts else tip_pts.copy()
    if len(tip_pts) < 3:
        return None
    cx, cz, tip_r, rms = kasa_circle_fit(tip_pts[:, 0], tip_pts[:, 2])
    root_r = float(np.median(root_radii)) if root_radii else float(np.median(arc_prof))
    con_cx, con_cz, con_rt, con_rr, con_rms = concentric_circle_fit(
        tip_pts[:, 0], tip_pts[:, 2], root_pts[:, 0], root_pts[:, 2]
    )

    mu = np.mean(tip_pts, axis=0)
    _, _, vt = np.linalg.svd(tip_pts - mu)
    ax_dir = vt[-1]
    if ax_dir[1] < 0:
        ax_dir = -ax_dir

    ang_tips = np.degrees(np.arctan2(tip_pts[:, 2] - cz, tip_pts[:, 0] - cx))
    ang_tips_unw = np.degrees(np.unwrap(np.radians(ang_tips)))
    diffs = np.diff(np.sort(ang_tips_unw))
    pitch_deg = float(np.median(diffs)) if len(diffs) else float(best_lag * bin_deg)
    arc_deg = float(np.max(ang_tips_unw) - np.min(ang_tips_unw) + pitch_deg)

    return {
        "axis_point": [cx, float(mu[1]), cz],
        "axis_dir": [float(ax_dir[0]), float(ax_dir[1]), float(ax_dir[2])],
        "tip_radius": float(tip_r),
        "root_radius": float(root_r),
        "kasa_rms": float(rms),
        "ac_lag_bins": best_lag,
        "ac_peak": ac_peak,
        "angular_pitch_deg": pitch_deg,
        "tooth_count": int(len(tip_pts)),
        "arc_extent_deg": arc_deg,
        "arc_start_deg": float(np.min(ang_tips_unw)),
        "arc_end_deg": float(np.max(ang_tips_unw)),
        "concentric": {"cx": con_cx, "cz": con_cz, "R_tip": con_rt, "R_root": con_rr, "rms": con_rms},
        "tip_pts": tip_pts,
        "root_pts": root_pts,
    }


def eval_box(coords, names, box):
    m = np.ones(len(coords), dtype=bool)
    for k, i in zip(names, range(len(names))):
        if k in box:
            lo, hi = box[k]
            m &= (coords[:, i] >= lo) & (coords[:, i] <= hi)
    return m


def build_face_adjacency(w_idx_sub):
    """Build dual edge list (fa, fb) on welded shared edges for a face subset (0..F-1)."""
    nf = len(w_idx_sub)
    f_ids = np.tile(np.arange(nf, dtype=np.int32), 3)
    e0 = w_idx_sub[:, [0, 1]]
    e1 = w_idx_sub[:, [1, 2]]
    e2 = w_idx_sub[:, [2, 0]]
    edges = np.vstack([e0, e1, e2])
    va = np.minimum(edges[:, 0], edges[:, 1])
    vb = np.maximum(edges[:, 0], edges[:, 1])
    # Pack edge key into int64 (n_welded < 1e6 << 2^21)
    keys = va.astype(np.int64) * 2097152 + vb.astype(np.int64)
    order = np.argsort(keys, kind="mergesort")
    sk = keys[order]
    sf = f_ids[order]
    same = sk[:-1] == sk[1:]
    fa = sf[:-1][same]
    fb = sf[1:][same]
    # Also connect k, k+2 if non-manifold 3-face edge
    if len(sk) > 2:
        same2 = sk[:-2] == sk[2:]
        if np.any(same2):
            fa = np.r_[fa, sf[:-2][same2]]
            fb = np.r_[fb, sf[2:][same2]]
    keep = fa != fb
    return fa[keep], fb[keep]


def write_debug_glb(out_path, parts_list, points_xyz=None):
    """Write self-contained regions_debug.glb (1 node+mesh per label + optional POINTS primitive)."""
    bin_chunks = []
    byte_off = 0

    def pad4(b):
        rem = len(b) & 3
        return b if rem == 0 else b + b"\x00" * (4 - rem)

    buffer_views = []
    accessors = []
    materials = []
    meshes = []
    nodes = []

    def add_bv(raw_bytes, target=None):
        nonlocal byte_off
        padded = pad4(raw_bytes)
        idx = len(buffer_views)
        bv = {"buffer": 0, "byteOffset": byte_off, "byteLength": len(raw_bytes)}
        if target is not None:
            bv["target"] = target
        buffer_views.append(bv)
        bin_chunks.append(padded)
        byte_off += len(padded)
        return idx

    def add_acc(bv_idx, count, ctype, atype, min_v=None, max_v=None):
        idx = len(accessors)
        acc = {"bufferView": bv_idx, "componentType": ctype, "count": int(count), "type": atype}
        if min_v is not None:
            acc["min"] = [float(x) for x in min_v]
            acc["max"] = [float(x) for x in max_v]
        accessors.append(acc)
        return idx

    for name, color_hex, p_arr, n_arr, i_arr in parts_list:
        if len(i_arr) == 0:
            continue
        p_c = np.ascontiguousarray(p_arr, dtype=np.float32)
        n_c = np.ascontiguousarray(n_arr, dtype=np.float32)
        i_c = np.ascontiguousarray(i_arr.ravel(), dtype=np.uint32)

        bv_p = add_bv(p_c.tobytes(), 34962)
        bv_n = add_bv(n_c.tobytes(), 34962)
        bv_i = add_bv(i_c.tobytes(), 34963)

        acc_p = add_acc(bv_p, len(p_c), 5126, "VEC3", p_c.min(axis=0), p_c.max(axis=0))
        acc_n = add_acc(bv_n, len(n_c), 5126, "VEC3")
        acc_i = add_acc(bv_i, len(i_c), 5125, "SCALAR", [int(i_c.min())], [int(i_c.max())])

        mat_idx = len(materials)
        materials.append(
            {
                "name": f"mat_{name}",
                "pbrMetallicRoughness": {
                    "baseColorFactor": hex_to_rgba(color_hex),
                    "metallicFactor": 0.0,
                    "roughnessFactor": 0.8,
                },
            }
        )
        mesh_idx = len(meshes)
        meshes.append(
            {
                "name": name,
                "primitives": [
                    {"attributes": {"POSITION": acc_p, "NORMAL": acc_n}, "indices": acc_i, "material": mat_idx, "mode": 4}
                ],
            }
        )
        nodes.append({"name": name, "mesh": mesh_idx})

    if points_xyz is not None and len(points_xyz) > 0:
        pt_c = np.ascontiguousarray(points_xyz, dtype=np.float32)
        bv_pt = add_bv(pt_c.tobytes(), 34962)
        acc_pt = add_acc(bv_pt, len(pt_c), 5126, "VEC3", pt_c.min(axis=0), pt_c.max(axis=0))
        mat_idx = len(materials)
        materials.append(
            {
                "name": "mat_tooth_tips",
                "pbrMetallicRoughness": {"baseColorFactor": [0.0, 0.0, 0.0, 1.0], "metallicFactor": 0.0, "roughnessFactor": 1.0},
            }
        )
        mesh_idx = len(meshes)
        meshes.append(
            {"name": "tooth_tips", "primitives": [{"attributes": {"POSITION": acc_pt}, "material": mat_idx, "mode": 0}]}
        )
        nodes.append({"name": "tooth_tips", "mesh": mesh_idx})

    bin_blob = b"".join(bin_chunks)
    gltf = {
        "asset": {"version": "2.0", "generator": "m777_1_partition.py"},
        "scene": 0,
        "scenes": [{"nodes": list(range(len(nodes)))}],
        "nodes": nodes,
        "meshes": meshes,
        "materials": materials,
        "bufferViews": buffer_views,
        "accessors": accessors,
        "buffers": [{"byteLength": len(bin_blob)}],
    }
    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    while len(json_bytes) & 3:
        json_bytes += b" "
    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_blob)
    with open(out_path, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, total_len))
        f.write(struct.pack("<II", len(json_bytes), 0x4E4F534A))
        f.write(json_bytes)
        f.write(struct.pack("<II", len(bin_blob), 0x004E4942))
        f.write(bin_blob)


def main(glb_path=None, scr_dir=None, tray_pose="lifted"):
    out_scr = scr_dir or SCR
    in_glb = glb_path or M777_1_GLB
    os.makedirs(out_scr, exist_ok=True)
    pos, norm, uv, idx, _, tri_node_list = read_glb_raw(in_glb, tray_pose=tray_pose)
    n_orig_verts = len(pos)
    n_orig_tris = len(idx)
    print(f"Loaded {os.path.basename(in_glb)}: verts={n_orig_verts:,}, tris={n_orig_tris:,}, multi_node={tri_node_list is not None}")

    # 1a. Weld by exact position
    pos_c = np.ascontiguousarray(pos, dtype=np.float32)
    _, first_idx, inv = np.unique(pos_c.view(np.dtype((np.void, 12))).ravel(), return_index=True, return_inverse=True)
    w_pos = pos_c[first_idx]
    n_welded = len(w_pos)

    w_idx_all = inv[idx]
    degen_mask = (
        (w_idx_all[:, 0] == w_idx_all[:, 1])
        | (w_idx_all[:, 1] == w_idx_all[:, 2])
        | (w_idx_all[:, 2] == w_idx_all[:, 0])
    )
    n_degen = int(np.sum(degen_mask))
    valid_tri_ids = np.where(~degen_mask)[0]
    w_idx = w_idx_all[valid_tri_ids]
    print(f"Welded verts={n_welded:,}, dropped degenerate tris={n_degen}, valid tris={len(w_idx):,}")

    # Connected components on welded vertex graph
    edges = np.vstack([w_idx[:, [0, 1]], w_idx[:, [1, 2]], w_idx[:, [2, 0]]])
    rows = np.r_[edges[:, 0], edges[:, 1]]
    cols = np.r_[edges[:, 1], edges[:, 0]]
    adj = coo_matrix((np.ones(len(rows), dtype=np.int8), (rows, cols)), shape=(n_welded, n_welded)).tocsr()
    n_comp, comp_labels = csgraph.connected_components(adj, directed=False)
    comp_v_counts = np.bincount(comp_labels, minlength=n_comp)
    face_comp = comp_labels[w_idx[:, 0]]
    order = np.argsort(-comp_v_counts)
    main_comp_id = int(order[0])

    if tri_node_list is not None:
        tn_valid = np.array([tri_node_list[i] for i in valid_tri_ids])
        body_nodes = {"M777_1_Body", "M777_1_Static_Base", "M777_1_Raised_Upper", "M777_1_Breech_Cover", "Fix_Loading_Tray"}
        # Exclude 1k..20k loose components embedded inside M777_1_Body / M777_1_Raised_Upper so loose_0..3 stay distinct,
        # while merging body, breech cover, and Fix_Loading_Tray into main_face_mask.
        is_loose_uc = np.isin(tn_valid, ["M777_1_Body", "M777_1_Raised_Upper"]) & (comp_v_counts[face_comp] >= 1000) & (comp_v_counts[face_comp] <= 20000)
        main_face_mask = np.isin(tn_valid, list(body_nodes)) & (~is_loose_uc)
        main_v_mask = np.zeros(n_welded, dtype=bool)
        main_v_mask[w_idx[main_face_mask].ravel()] = True
    else:
        main_face_mask = face_comp == main_comp_id
        main_v_mask = comp_labels == main_comp_id

    loose_pieces = []
    loose_comp_map = {}
    for k in order:
        vc = int(comp_v_counts[k])
        if k == main_comp_id:
            continue
        vmask = comp_labels == k
        if tri_node_list is not None:
            f_k = face_comp == k
            if not np.any(np.isin(tn_valid[f_k], ["M777_1_Body", "M777_1_Raised_Upper"])):
                continue
        vp = w_pos[vmask]
        fc = int(np.sum(face_comp == k))
        if 1000 <= vc <= 20000:
            lid = f"loose_{len(loose_pieces)}"
            loose_comp_map[int(k)] = lid
            loose_pieces.append(
                {
                    "name": lid,
                    "component_id": int(k),
                    "welded_verts": vc,
                    "faces": fc,
                    "bbox_min": [round(float(v), 6) for v in vp.min(axis=0)],
                    "bbox_max": [round(float(v), 6) for v in vp.max(axis=0)],
                    "centroid": [round(float(v), 6) for v in vp.mean(axis=0)],
                }
            )
    with open(os.path.join(out_scr, "loose_pieces.json"), "w", encoding="utf-8") as lf:
        json.dump(loose_pieces, lf, indent=2)
    print(f"Main comp: verts={comp_v_counts[main_comp_id]:,}, Loose pieces (1k..20k): {len(loose_pieces)}")

    # 1b. Bore axis from main component (or barrel nodes) z in [0.35, 0.60]
    def fit_bore(z0, z1):
        pts = w_pos[main_v_mask & (w_pos[:, 2] >= z0) & (w_pos[:, 2] <= z1) & (w_pos[:, 1] >= 0.14)]
        c = pts.mean(axis=0).astype(np.float64)
        evals, evecs = np.linalg.eigh(np.cov((pts - c).T))
        d = evecs[:, int(np.argmax(evals))]
        if d[2] < 0:
            d = -d
        d = d / np.linalg.norm(d)
        elev = math.degrees(math.atan2(float(d[1]), math.hypot(float(d[0]), float(d[2]))))
        return c, d, elev, len(pts)

    bore_c, bore_d, bore_elev, bore_n = fit_bore(0.35, 0.60)
    _, _, elev_lo, _ = fit_bore(0.30, 0.55)
    _, _, elev_hi, _ = fit_bore(0.40, 0.65)
    e_l = np.cross(bore_d, np.array([0.0, 1.0, 0.0], dtype=np.float64))
    e_l /= np.linalg.norm(e_l)
    e_v = np.cross(e_l, bore_d)
    e_v /= np.linalg.norm(e_v)

    # Save bore profile CSV
    main_pts = w_pos[main_v_mask].astype(np.float64)
    rel_v = main_pts - bore_c[None, :]
    sv = rel_v @ bore_d
    latv = rel_v @ e_l
    vertv = rel_v @ e_v
    edges_s = np.arange(math.floor(sv.min() / 0.002) * 0.002, sv.max() + 0.002, 0.002)
    prof_rows = []
    for k in range(len(edges_s) - 1):
        sa, sb = edges_s[k], edges_s[k + 1]
        in_s = (sv >= sa) & (sv < sb)
        if not np.any(in_s):
            continue
        cor = in_s & (np.abs(latv) < 0.08) & (vertv > -0.10)
        prof_rows.append(
            {
                "s_mid": round(0.5 * (sa + sb), 4),
                "n_full": int(np.sum(in_s)),
                "max_abs_lat_full": round(float(np.max(np.abs(latv[in_s]))), 5),
                "min_vert_full": round(float(np.min(vertv[in_s])), 5),
                "max_vert_full": round(float(np.max(vertv[in_s])), 5),
                "n_corridor": int(np.sum(cor)),
                "max_abs_lat_corridor": round(float(np.max(np.abs(latv[cor]))), 5) if np.any(cor) else 0.0,
                "min_vert_corridor": round(float(np.min(vertv[cor])), 5) if np.any(cor) else 0.0,
                "max_vert_corridor": round(float(np.max(vertv[cor])), 5) if np.any(cor) else 0.0,
            }
        )
    with open(os.path.join(out_scr, "bore_profile.csv"), "w", newline="", encoding="utf-8") as cf:
        wr = csv.DictWriter(cf, fieldnames=list(prof_rows[0].keys()))
        wr.writeheader()
        wr.writerows(prof_rows)

    # 1c. Azimuth axis from rack teeth (y=[0.0235, 0.0265], rear arc away from pinion) + pinion fit
    dx0, dz0 = main_pts[:, 0], main_pts[:, 2] + 0.12
    r0 = np.hypot(dx0, dz0)
    a0 = np.degrees(np.arctan2(dz0, dx0))
    rk_pts = main_pts[(main_pts[:, 1] >= 0.0235) & (main_pts[:, 1] <= 0.0265) & (a0 >= -97.5) & (a0 <= -59.0) & (r0 >= 0.114) & (r0 <= 0.124)]
    rk_fit = analyze_toothed_band(rk_pts, 0.0, -0.12, outward=True, n_bins=7200, min_lag=40, max_lag=120)
    rk_fit = analyze_toothed_band(rk_pts, rk_fit["concentric"]["cx"], rk_fit["concentric"]["cz"], outward=True, n_bins=7200, min_lag=40, max_lag=120)

    # Bootstrap concentric rack center (200 resamples of tip+root points)
    con = rk_fit["concentric"]
    tp, rp = rk_fit["tip_pts"], rk_fit["root_pts"]
    rng = np.random.default_rng(42)
    boot_dists = []
    for _ in range(200):
        it_s = rng.integers(0, len(tp), size=len(tp))
        ir_s = rng.integers(0, len(rp), size=len(rp))
        bcx, bcz, _, _, _ = concentric_circle_fit(tp[it_s, 0], tp[it_s, 2], rp[ir_s, 0], rp[ir_s, 2])
        boot_dists.append(math.hypot(bcx - con["cx"], bcz - con["cz"]))
    boot_95_mm = float(np.percentile(boot_dists, 95) * 1000.0)

    # Also fit base drum lower cylinder for reference comparison
    cyl_pts = main_pts[(main_pts[:, 1] >= 0.010) & (main_pts[:, 1] <= 0.017) & (np.abs(main_pts[:, 0]) < 0.09) & (main_pts[:, 2] < -0.18)]
    drum_cx, drum_cz, drum_r, drum_rms = kasa_circle_fit(cyl_pts[:, 0], cyl_pts[:, 2])
    con_vs_drum_mm = math.hypot(con["cx"] - drum_cx, con["cz"] - drum_cz) * 1000.0

    # Pinion fit on exposed outer rear arc [-175..-5] at y=[0.025, 0.029]
    pin_pts = main_pts[(main_pts[:, 1] >= 0.025) & (main_pts[:, 1] <= 0.029) & (np.hypot(main_pts[:, 0] - 0.0598, main_pts[:, 2] + 0.2455) < 0.016)]
    pin_ang = np.degrees(np.arctan2(pin_pts[:, 2] + 0.2455, pin_pts[:, 0] - 0.0598))
    pin_exp = pin_pts[(pin_ang >= -175.0) & (pin_ang <= -5.0)]
    pin_fit = analyze_toothed_band(pin_exp, 0.0598, -0.2455, outward=True, n_bins=1800, min_lag=40, max_lag=180)
    pin_fit = analyze_toothed_band(pin_exp, pin_fit["axis_point"][0], pin_fit["axis_point"][2], outward=True, n_bins=1800, min_lag=40, max_lag=180)

    az_cx, az_cz = con["cx"], con["cz"]
    az_cy = rk_fit["axis_point"][1]
    r_pitch_rack = 0.5 * (con["R_tip"] + con["R_root"])
    r_pitch_pin = 0.5 * (pin_fit["tip_radius"] + pin_fit["root_radius"])
    pin_cx, _, pin_cz = pin_fit["axis_point"]
    cdist = math.hypot(pin_cx - az_cx, pin_cz - az_cz)
    cdist_err = cdist - (r_pitch_rack + r_pitch_pin)
    req_arc_deg = 45.0 + 4.0 * rk_fit["angular_pitch_deg"]
    shortfall_deg = req_arc_deg - rk_fit["arc_extent_deg"]

    axes_info = {
        "bore": {
            "point": [round(float(v), 6) for v in bore_c],
            "dir": [round(float(v), 6) for v in bore_d],
            "e_l": [round(float(v), 6) for v in e_l],
            "e_v": [round(float(v), 6) for v in e_v],
            "elevation_deg": round(bore_elev, 4),
            "stability_shift_minus_005_deg": round(elev_lo, 4),
            "stability_shift_plus_005_deg": round(elev_hi, 4),
            "sample_verts": bore_n,
        },
        "azimuth_rack": {
            "axis_point": [round(float(az_cx), 6), round(float(az_cy), 6), round(float(az_cz), 6)],
            "axis_dir": [round(float(v), 6) for v in rk_fit["axis_dir"]],
            "tip_radius": round(con["R_tip"], 6),
            "root_radius": round(con["R_root"], 6),
            "pitch_radius": round(r_pitch_rack, 6),
            "concentric_rms": round(con["rms"], 6),
            "tips_only_kasa": {
                "cx": round(rk_fit["axis_point"][0], 6),
                "cz": round(rk_fit["axis_point"][2], 6),
                "tip_radius": round(rk_fit["tip_radius"], 6),
                "rms": round(rk_fit["kasa_rms"], 6),
            },
            "bootstrap_200_spread_95_mm": round(boot_95_mm, 3),
            "dist_to_base_drum_mm": round(con_vs_drum_mm, 3),
            "teeth_direction": "outward",
            "angular_pitch_deg": round(rk_fit["angular_pitch_deg"], 4),
            "tooth_count": rk_fit["tooth_count"],
            "arc_extent_deg": round(rk_fit["arc_extent_deg"], 3),
            "arc_start_deg": round(rk_fit["arc_start_deg"], 3),
            "arc_end_deg": round(rk_fit["arc_end_deg"], 3),
            "required_45_plus_4pitch_deg": round(req_arc_deg, 3),
            "covers_required_arc": bool(shortfall_deg <= 0.0),
            "shortfall_deg": round(shortfall_deg, 3),
            "base_drum_circle": {"cx": round(drum_cx, 6), "cz": round(drum_cz, 6), "R": round(drum_r, 6), "rms": round(drum_rms, 6)},
        },
        "pinion": {
            "axis_point": [round(float(v), 6) for v in pin_fit["axis_point"]],
            "axis_dir": [round(float(v), 6) for v in pin_fit["axis_dir"]],
            "tip_radius": round(pin_fit["tip_radius"], 6),
            "root_radius": round(pin_fit["root_radius"], 6),
            "pitch_radius": round(r_pitch_pin, 6),
            "kasa_rms": round(pin_fit["kasa_rms"], 6),
            "angular_pitch_deg": round(pin_fit["angular_pitch_deg"], 4),
            "exposed_teeth_half_arc": pin_fit["tooth_count"],
            "est_full_tooth_count": int(round(360.0 / pin_fit["angular_pitch_deg"])),
            "center_distance": round(cdist, 6),
            "sum_pitch_radii": round(r_pitch_rack + r_pitch_pin, 6),
            "center_distance_error_m": round(cdist_err, 6),
        },
    }
    with open(os.path.join(out_scr, "axes.json"), "w", encoding="utf-8") as af:
        json.dump(axes_info, af, indent=2)
    print("Axes fit summary:", flush=True)
    print(f"  Bore elev={bore_elev:.4f} deg", flush=True)
    print(
        f"  Rack concentric: center=({az_cx:.5f}, {az_cz:.5f}) R_tip={con['R_tip']:.5f} R_root={con['R_root']:.5f} "
        f"rms={con['rms']*1000:.3f}mm boot95={boot_95_mm:.3f}mm drum_diff={con_vs_drum_mm:.2f}mm "
        f"pitch={rk_fit['angular_pitch_deg']:.3f}deg teeth={rk_fit['tooth_count']} arc={rk_fit['arc_extent_deg']:.2f}deg vs req {req_arc_deg:.2f}deg (shortfall={shortfall_deg:.2f}deg)",
        flush=True,
    )
    print(f"  Pinion: center=({pin_cx:.5f}, {pin_cz:.5f}) R_tip={pin_fit['tip_radius']:.5f} teeth~{axes_info['pinion']['est_full_tooth_count']} cdist_err={cdist_err*1000:.2f}mm", flush=True)

    # 1d. Classify main component faces by centroid
    dh_detected = max(0.0, float(bore_c[1]) - 0.181327)
    is_raised = dh_detected > 0.015
    print(f"  Detected vertical raise dh={dh_detected:.5f} (is_raised={is_raised})", flush=True)
    main_tri_indices = np.where(main_face_mask)[0]
    w_idx_main = w_idx[main_tri_indices]
    f_cen = (
        w_pos[w_idx_main[:, 0]].astype(np.float64)
        + w_pos[w_idx_main[:, 1]].astype(np.float64)
        + w_pos[w_idx_main[:, 2]].astype(np.float64)
    ) / 3.0

    # Coordinates in bore & azimuth frames per main face
    f_rel_b = f_cen - bore_c[None, :]
    f_s = f_rel_b @ bore_d
    f_lat = f_rel_b @ e_l
    f_vert = f_rel_b @ e_v
    f_bore = np.column_stack([f_s, f_lat, f_vert])

    f_dx = f_cen[:, 0] - az_cx
    f_dz = f_cen[:, 2] - az_cz
    f_rho = np.hypot(f_dx, f_dz)
    f_ang = np.degrees(np.arctan2(f_dz, f_dx))
    f_az = np.column_stack([f_rho, f_ang, f_cen[:, 1]])

    # Wheel cylinder fits on outer tire faces
    w_cy_l, w_cz_l, w_r_l = 0.0555, 0.0890, 0.0585
    w_cy_r, w_cz_r, w_r_r = 0.0555, 0.0890, 0.0585

    # Main region cuts
    S_CRADLE_FRONT = -0.200
    S_CRADLE_REAR = -0.665
    CRADLE_W = 0.069
    CRADLE_B = 0.053
    CRADLE_T = 0.052
    R_DISC = 0.115
    Y_RING_TOP = 0.048

    main_lab = np.full(len(w_idx_main), -1, dtype=np.int16)
    label_names = [
        "barrel_group",
        "breech",
        "cradle",
        "base_disc",
        "wheels",
        "front_legs",
        "rear_trails",
        "upper_carriage",
        "rack",
        "pinion",
        "traverse_handwheel",
        "traverse_shaft",
        "elevation_handwheel_top",
        "loading_tray",
        "breech_cover",
        "sight_left",
        "sight_right",
    ]
    L_IDX = {n: i for i, n in enumerate(label_names)}

    # 0. barrel_group: forward of cradle front plane inside tube/muzzle envelope
    m_barrel = (f_s > S_CRADLE_FRONT) & (np.abs(f_lat) < 0.060) & (f_vert > -0.050)
    main_lab[m_barrel] = L_IDX["barrel_group"]

    # 1. breech: rear end of bore before cradle (ring + block corridor, raised above base_disc floor y>=0.052+dh)
    m_breech = (main_lab < 0) & (f_s >= -0.715) & (f_s < -0.585) & (np.abs(f_lat) <= 0.028) & (f_vert >= -0.036) & (f_vert <= 0.042) & (f_cen[:, 1] >= 0.052 + dh_detected)
    main_lab[m_breech] = L_IDX["breech"]

    # 2. cradle: bore-aligned box in [S_CRADLE_REAR, S_CRADLE_FRONT], plus wide/tall forward sub-envelope for recoil/equilibrator & top box
    m_cradle_core = (
        (f_s >= S_CRADLE_REAR)
        & (f_s <= S_CRADLE_FRONT)
        & (np.abs(f_lat) <= CRADLE_W)
        & (f_vert >= -CRADLE_B)
        & (f_vert <= CRADLE_T)
    )
    m_cradle_fwd_equip = (
        (f_s >= -0.575)
        & (f_s <= S_CRADLE_FRONT)
        & (np.abs(f_lat) <= 0.095)
        & (f_vert >= -0.038)
        & (f_vert <= 0.088)
    )
    main_lab[(main_lab < 0) & (m_cradle_core | m_cradle_fwd_equip) & (f_cen[:, 1] >= 0.048 + dh_detected)] = L_IDX["cradle"]

    # 3. wheels: fitted cylinders on left/right tires (inner face |x|>=0.123, outer |x|<=0.164)
    m_wl = (f_cen[:, 0] > 0.123) & (f_cen[:, 0] < 0.164) & (np.hypot(f_cen[:, 2] - w_cz_l, f_cen[:, 1] - w_cy_l) <= w_r_l)
    m_wr = (f_cen[:, 0] < -0.123) & (f_cen[:, 0] > -0.164) & (np.hypot(f_cen[:, 2] - w_cz_r, f_cen[:, 1] - w_cy_r) <= w_r_r)
    main_lab[(main_lab < 0) & (m_wl | m_wr)] = L_IDX["wheels"]

    # 4. base_disc: azimuth rho < R_DISC and y below ring-top plane (plus outer flange up to 0.123 below y=0.040)
    rho_drum = np.hypot(f_cen[:, 0] - drum_cx, f_cen[:, 2] - drum_cz)
    m_disc = (main_lab < 0) & (((rho_drum <= R_DISC) & (f_cen[:, 1] <= Y_RING_TOP)) | ((rho_drum <= 0.123) & (f_cen[:, 1] <= 0.040)))
    main_lab[m_disc] = L_IDX["base_disc"]

    # 5. front_legs & rear_trails: low faces outside disc, split rear of the 4-bolt base socket (-0.175)
    m_low = (main_lab < 0) & (rho_drum > R_DISC - 0.004) & (f_cen[:, 1] < 0.086)
    main_lab[m_low & (f_cen[:, 2] >= -0.175)] = L_IDX["front_legs"]
    main_lab[m_low & (f_cen[:, 2] < -0.175)] = L_IDX["rear_trails"]

    # 6. upper_carriage: remainder of main component
    main_lab[main_lab < 0] = L_IDX["upper_carriage"]

    # Build face adjacency on main component
    t0_adj = time.time()
    print("Building face adjacency graph on main component...", flush=True)
    fa, fb = build_face_adjacency(w_idx_main)
    nf_main = len(w_idx_main)
    print(f"  Built {len(fa):,} dual edges in {time.time() - t0_adj:.2f}s", flush=True)

    # Fragment cleanup (< 200 faces per label-connected component, up to 5 passes) — O(F) vectorized
    moved_total = 0
    for it in range(5):
        same = main_lab[fa] == main_lab[fb]
        g_same = coo_matrix(
            (np.ones(int(np.sum(same)), dtype=np.int8), (fa[same], fb[same])),
            shape=(nf_main, nf_main),
        ).tocsr()
        n_fc, fc_ids = csgraph.connected_components(g_same, directed=False)
        fc_sizes = np.bincount(fc_ids, minlength=n_fc)
        small_mask_comp = fc_sizes < 200
        if not np.any(small_mask_comp):
            break
        comp_lbl = np.empty(n_fc, dtype=np.int16)
        comp_lbl[fc_ids] = main_lab
        diff = ~same
        ca = fc_ids[fa[diff]]
        cb = fc_ids[fb[diff]]
        la = main_lab[fa[diff]]
        lb = main_lab[fb[diff]]
        votes = defaultdict(lambda: defaultdict(int))
        sel_a = np.where(small_mask_comp[ca])[0]
        for k_i in sel_a:
            votes[int(ca[k_i])][int(lb[k_i])] += 1
        sel_b = np.where(small_mask_comp[cb])[0]
        for k_i in sel_b:
            votes[int(cb[k_i])][int(la[k_i])] += 1
        for cid, vc in votes.items():
            comp_lbl[cid] = max(vc.items(), key=lambda kv: kv[1])[0]
        new_lab = comp_lbl[fc_ids]
        moved_it = int(np.sum(new_lab != main_lab))
        main_lab = new_lab
        moved_total += moved_it
        print(f"  cleanup iter {it+1}: n_fc={n_fc:,}, moved {moved_it:,} faces", flush=True)
        if moved_it == 0:
            break

    # 1e. Carve small mechanical parts using bounded multi-source geodesic growth (Dijkstra min_only=True)
    _fe1 = w_pos[w_idx_main[:, 1]].astype(np.float64) - w_pos[w_idx_main[:, 0]].astype(np.float64)
    _fe2 = w_pos[w_idx_main[:, 2]].astype(np.float64) - w_pos[w_idx_main[:, 0]].astype(np.float64)
    _fn = np.cross(_fe1, _fe2)
    _fl = np.linalg.norm(_fn, axis=1, keepdims=True)
    main_fnorm = np.where(_fl > 1e-12, _fn / _fl, 0.0)
    tn_main = np.array([tri_node_list[valid_tri_ids[i]] for i in main_tri_indices]) if tri_node_list is not None else None

    edge_dists = np.linalg.norm(f_cen[fa] - f_cen[fb], axis=1) + 1e-7
    boundary_all = {}
    locked_part = np.zeros(nf_main, dtype=bool)
    for pname, raw_spec in SELECTORS.items():
        spec = raw_spec["unraised_fallback"] if (pname == "loading_tray" and (tn_main is None) and "unraised_fallback" in raw_spec) else raw_spec
        frame = spec["frame"]
        bound_box = {k: list(v) for k, v in spec["bound"].items()}
        seed_box = {k: list(v) for k, v in spec["seed"].items()} if "seed" in spec else None

        if is_raised and frame == "model" and pname in ("traverse_handwheel", "traverse_shaft", "elevation_handwheel_top", "breech_cover", "sight_left", "sight_right"):
            lo_add = 0.0 if pname == "traverse_shaft" else dh_detected
            if "y" in bound_box:
                bound_box["y"] = [bound_box["y"][0] + lo_add, bound_box["y"][1] + dh_detected]
            if seed_box is not None and "y" in seed_box:
                seed_box["y"] = [seed_box["y"][0] + lo_add, seed_box["y"][1] + dh_detected]

        if frame == "model":
            coords = f_cen
            cnames = ("x", "y", "z")
        elif frame == "bore":
            coords = f_bore
            cnames = ("s", "lat", "vert")
        else:
            coords = f_az
            cnames = ("rho", "ang_deg", "y")

        cand_mask = eval_box(coords, cnames, bound_box) & (~locked_part)
        if pname == "loading_tray" and tn_main is not None:
            cand_mask &= (tn_main == "Fix_Loading_Tray")
        if pname == "breech_cover" and tn_main is not None:
            cand_mask = (tn_main == "M777_1_Breech_Cover") & (~locked_part)
            fg_mask = cand_mask.copy()
        elif seed_box is not None:
            fg_mask = cand_mask & eval_box(coords, cnames, seed_box)
        else:
            sc = spec["seed_cyl"]
            rr_s = np.hypot(f_cen[:, 0] - sc["cx"], f_cen[:, 2] - sc["cz"])
            fg_mask = cand_mask & (rr_s >= sc["r"][0]) & (rr_s <= sc["r"][1]) & (f_cen[:, 1] >= sc["y"][0]) & (f_cen[:, 1] <= sc["y"][1])

        if "flat_plate_min_abs_ev" in spec:
            # Flat-plate / upward-normal filter so recoil cylinders & side rods cannot seed or join
            flat_ok = np.abs(main_fnorm @ e_v) >= float(spec["flat_plate_min_abs_ev"])
            fg_mask &= flat_ok
            if tn_main is None:
                cand_mask &= (flat_ok | (np.abs(f_lat) <= 0.017))

        # Special anti-bleed background constraint between pinion & rack
        extra_bg = np.zeros(nf_main, dtype=bool)
        if pname == "pinion":
            extra_bg = cand_mask & (f_rho <= rk_fit["tip_radius"] - 0.002)
            fg_mask &= ~extra_bg
        elif pname == "rack":
            extra_bg = cand_mask & (np.hypot(f_cen[:, 0] - pin_cx, f_cen[:, 2] - pin_cz) <= pin_fit["tip_radius"] + 0.001)
            fg_mask &= ~extra_bg

        # Boundary faces of cand_mask (faces inside cand_mask with an edge leaving cand_mask)
        cross_cand = cand_mask[fa] ^ cand_mask[fb]
        bg_mask = np.zeros(nf_main, dtype=bool)
        bg_mask[fa[cross_cand & cand_mask[fa]]] = True
        bg_mask[fb[cross_cand & cand_mask[fb]]] = True
        bg_mask = (bg_mask | extra_bg) & (~fg_mask)

        fg_nodes = np.where(fg_mask)[0]
        bg_nodes = np.where(bg_mask)[0]
        if len(fg_nodes) == 0:
            print(f"  WARN {pname}: 0 fg seed faces!")
            continue

        cand_e = cand_mask[fa] & cand_mask[fb]
        sub_a = fa[cand_e]
        sub_b = fb[cand_e]
        sub_w = edge_dists[cand_e]
        sub_g = coo_matrix(
            (np.r_[sub_w, sub_w], (np.r_[sub_a, sub_b], np.r_[sub_b, sub_a])),
            shape=(nf_main, nf_main),
        ).tocsr()

        d_fg = csgraph.dijkstra(sub_g, directed=False, indices=fg_nodes, min_only=True)
        if len(bg_nodes) > 0:
            d_bg = csgraph.dijkstra(sub_g, directed=False, indices=bg_nodes, min_only=True)
            win = cand_mask & np.isfinite(d_fg) & (d_fg <= d_bg)
        else:
            win = cand_mask & np.isfinite(d_fg)

        # Keep only faces connected to fg seeds inside win (no disconnected stray pockets)
        main_lab[win] = L_IDX[pname]
        locked_part |= win
        boundary_all[pname] = int(np.sum(win))
        print(f"  part {pname:24s}: cand={int(cand_mask.sum()):6d} fg={len(fg_nodes):5d} bg={len(bg_nodes):4d} -> {boundary_all[pname]:6d} faces", flush=True)

    # Measure minimum 3D distance between pinion-labelled vertices/faces and rack-labelled vertices/faces
    rk_f = np.where(main_lab == L_IDX["rack"])[0]
    pn_f = np.where(main_lab == L_IDX["pinion"])[0]
    if len(rk_f) > 0 and len(pn_f) > 0:
        rk_v = w_pos[np.unique(w_idx_main[rk_f].ravel())]
        pn_v = w_pos[np.unique(w_idx_main[pn_f].ravel())]
        min_pr_vert_m = float(cKDTree(rk_v).query(pn_v, k=1)[0].min())
        min_pr_cen_m = float(cKDTree(f_cen[rk_f]).query(f_cen[pn_f], k=1)[0].min())
    else:
        min_pr_vert_m = -1.0
        min_pr_cen_m = -1.0
    axes_info["pinion"]["min_3d_vert_dist_to_rack_mm"] = round(min_pr_vert_m * 1000.0, 3)
    axes_info["pinion"]["min_3d_centroid_dist_to_rack_mm"] = round(min_pr_cen_m * 1000.0, 3)
    with open(os.path.join(out_scr, "axes.json"), "w", encoding="utf-8") as af:
        json.dump(axes_info, af, indent=2)
    print(f"Pinion-rack min 3D distance: vert={min_pr_vert_m*1000:.3f}mm, centroid={min_pr_cen_m*1000:.3f}mm", flush=True)

    # Combine all valid face labels (main + 4 loose pieces) into global original-triangle int16 array
    full_names = list(label_names) + [lp["name"] for lp in loose_pieces]
    FULL_IDX = {n: i for i, n in enumerate(full_names)}

    valid_labels = np.full(len(w_idx), -1, dtype=np.int16)
    valid_labels[main_tri_indices] = main_lab
    for comp_id, lname in loose_comp_map.items():
        valid_labels[face_comp == comp_id] = FULL_IDX[lname]

    # Map back onto all original triangles (-1 = dropped degenerate or external Fix_* helper)
    face_labels_orig = np.full(n_orig_tris, -1, dtype=np.int16)
    face_labels_orig[valid_tri_ids] = valid_labels
    np.save(os.path.join(out_scr, "face_labels.npy"), face_labels_orig)

    # Verify sum rule
    valid_sum = int(np.sum(face_labels_orig >= 0))
    if tri_node_list is None:
        assert valid_sum == n_orig_tris - n_degen, f"Sum mismatch: {valid_sum} vs {n_orig_tris - n_degen}"

    # Build regions.json & compact debug meshes per label
    regions_meta = {
        "dropped_degenerate_faces": n_degen,
        "total_original_faces": n_orig_tris,
        "labeled_faces_sum": valid_sum,
        "cleanup_moved_faces": moved_total,
        "regions": {},
    }
    debug_parts = []
    # Compact using original vertex positions & normals per label so shading is clean
    for i, rname in enumerate(full_names):
        orig_f_ids = np.where(face_labels_orig == i)[0]
        if len(orig_f_ids) == 0:
            continue
        tris_orig = idx[orig_f_ids]
        used_v, local_i = np.unique(tris_orig.ravel(), return_inverse=True)
        p_sub = pos[used_v]
        n_sub = norm[used_v]
        i_sub = local_i.reshape(-1, 3)
        w_used = np.unique(inv[used_v])
        col = REGION_COLORS.get(rname, "#888888")
        regions_meta["regions"][rname] = {
            "label_id": i,
            "color": col,
            "faces": int(len(orig_f_ids)),
            "welded_verts": int(len(w_used)),
            "bbox_min": [round(float(v), 6) for v in p_sub.min(axis=0)],
            "bbox_max": [round(float(v), 6) for v in p_sub.max(axis=0)],
            "selector": SELECTORS.get(rname, "geometric_cut"),
        }
        debug_parts.append((rname, col, p_sub, n_sub, i_sub))

    with open(os.path.join(out_scr, "regions.json"), "w", encoding="utf-8") as rf:
        json.dump(regions_meta, rf, indent=2)

    tips_all = np.vstack([rk_fit["tip_pts"], pin_fit["tip_pts"]])
    dbg_glb = os.path.join(out_scr, "regions_debug.glb")
    write_debug_glb(dbg_glb, debug_parts, points_xyz=tips_all)
    print(f"Wrote {dbg_glb} ({os.path.getsize(dbg_glb) / 1048576:.2f} MB), labels={len(debug_parts)}, sum={valid_sum:,}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description="Partition M777_1 GLB into mechanical regions.")
    ap.add_argument("--glb", default=None, help="Input GLB path (defaults to M777_1.glb)")
    ap.add_argument("--scr", default=None, help="Output scratch directory")
    ap.add_argument("--pose", default="loading", choices=["stowed", "mid", "loading", "lifted", "low"], help="Tray animation pose for multi-node GLB")
    args = ap.parse_args()
    main(glb_path=args.glb, scr_dir=args.scr, tray_pose=args.pose)
