#!/usr/bin/env python3
"""
Processes the untouched sand-tan photogrammetry source M777_1.glb (read-only) using
m777_1_partition_data.npz into segmented, 3-LOD, meter-scale M777.glb with all
CAD Pass 7 articulated parts:
  1. Preserves original sand-tan PBR textures from M777_1.glb (zero olive re-tinting).
  2. Applies Pass 7 clean cuts & seals (Chamber_Liner, Cradle_Bottom_Seal, Breech_Cover_Plug),
     strips old welded tray stub & right cheek bracket.
  3. Segments original mesh into articulated rigid bodies in 1:1 world meters (S = 9.20):
     - Static: m777_trails, m777_wheels, m777_baseplate
     - Upper Carriage: m777_upper_carriage, m777_traverse_wheel, m777_elev_wheel_r
     - Cradle-local: m777_cradle, m777_barrel_group, m777_breech_cover
     with 3 crack-free LODs (LOD0/LOD1/LOD2 -> ~42-50k / ~16k / ~4k gun tris).
  4. Builds & transforms Pass 7 procedural multi-material hardware into node-local meter coords:
     - Fix_Chamber_Liner, Fix_Cradle_Bottom_Seal, Fix_Breech_Cover_Plug, Fix_Breech_Cover_Handle
     - Fix_Left_Elevation_Handwheel
     - Fix_Loading_Tray (steel U-trough + curved tan hand-cradle fingers + dark clamp + rear buffer)
     - Fix_Tray_Upper_Mount (sculpted tan cheek mount + manifold + manual lever + hydraulic fork + jumper hose)
     - Fix_Tray_Arm_Rear, Fix_Tray_Arm_Front (1-piece swept Bezier J-bend arms, single hyd clevis ear on front arm)
     - Fix_Tray_Hydraulic_Cyl (+ twin arching hoses), Fix_Tray_Hydraulic_Rod (chrome piston + clevis eye)
     - Fix_Curved_Rack (53.3-deg 32T continuous steel rack), Fix_Traverse_Pinion (32T matching pinion)
"""
import io
import json
import math
import os
import struct
from collections import deque
import numpy as np
from PIL import Image
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

HERE = os.path.dirname(os.path.abspath(__file__))
SRC_GLB = os.path.join(HERE, "M777_1.glb")
PART_NPZ = os.path.join(HERE, "m777_1_partition_data.npz")
GLB_PATH = os.path.join(HERE, "M777.glb")

SCALE = 9.20
CZ_RING = -0.129
TRUNNION_Z_NAT = -0.110
BARREL_SLOPE = 0.14834
BARREL_INTERCEPT = 0.11079
TRUNNION_Y_NAT = BARREL_SLOPE * TRUNNION_Z_NAT + BARREL_INTERCEPT
NATIVE_PITCH_RAD = math.atan(BARREL_SLOPE)

TRUNNION_WORLD = np.array(
    [0.0, round(TRUNNION_Y_NAT * SCALE, 5), round((TRUNNION_Z_NAT - CZ_RING) * SCALE, 5)],
    dtype=np.float64,
)

# Pass 7 Tray & Cover Constants (native M777_1 model units)
DS_BREECH = 0.125
L_MODEL = 0.0740
HALF_LEN = 0.5 * L_MODEL
S_FRONT_LOAD = -0.6260 + DS_BREECH
S_TAIL_LOAD = S_FRONT_LOAD - L_MODEL
S_MID_LOAD = 0.5 * (S_FRONT_LOAD + S_TAIL_LOAD)
COVER_PIVOT_NAT = np.array([0.0, 0.1260, -0.1640], dtype=np.float64)
ELEV_WHEEL_L_HUB_NAT = np.array([0.1025, 0.0880, -0.1280], dtype=np.float64)

# Exact meshed continuous rack & pinion (module m = 0.990 * 2 / 216 = 0.0091667 m)
RING_PITCH_R = 0.990
RING_TEETH = 216
PINION_TEETH = 32
PINION_PITCH_R = RING_PITCH_R * (PINION_TEETH / RING_TEETH)  # 0.1466667 m
PINION_CENTER_DIST = RING_PITCH_R + PINION_PITCH_R          # 1.1366667 m
PINION_ANGLE_RAD = math.radians(30.0)
RACK_HALF_TEETH = 16
GEAR_Y = 0.235
PINION_POS = [
    round(PINION_CENTER_DIST * math.sin(PINION_ANGLE_RAD), 6),
    GEAR_Y,
    round(-PINION_CENTER_DIST * math.cos(PINION_ANGLE_RAD), 6),
]


def srgb_to_linear(c):
    c = c / 255.0
    return ((c + 0.055) / 1.055) ** 2.4 if c > 0.04045 else c / 12.92


def rot_axis_angle_mat(axis, angle):
    axis = np.asarray(axis, dtype=np.float64)
    axis = axis / np.linalg.norm(axis)
    x, y, z = axis
    c = math.cos(angle)
    s = math.sin(angle)
    t = 1.0 - c
    return np.array([
        [t * x * x + c, t * x * y - s * z, t * x * z + s * y],
        [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
        [t * x * z - s * y, t * y * z + s * x, t * z * z + c],
    ], dtype=np.float64)


def mat3_to_quat_xyzw(R):
    tr = R[0, 0] + R[1, 1] + R[2, 2]
    if tr > 0.0:
        S = math.sqrt(tr + 1.0) * 2.0
        qw = 0.25 * S
        qx = (R[2, 1] - R[1, 2]) / S
        qy = (R[0, 2] - R[2, 0]) / S
        qz = (R[1, 0] - R[0, 1]) / S
    elif R[0, 0] > R[1, 1] and R[0, 0] > R[2, 2]:
        S = math.sqrt(1.0 + R[0, 0] - R[1, 1] - R[2, 2]) * 2.0
        qw = (R[2, 1] - R[1, 2]) / S
        qx = 0.25 * S
        qy = (R[0, 1] + R[1, 0]) / S
        qz = (R[0, 2] + R[2, 0]) / S
    elif R[1, 1] > R[2, 2]:
        S = math.sqrt(1.0 + R[1, 1] - R[0, 0] - R[2, 2]) * 2.0
        qw = (R[0, 2] - R[2, 0]) / S
        qx = (R[0, 1] + R[1, 0]) / S
        qy = 0.25 * S
        qz = (R[1, 2] + R[2, 1]) / S
    else:
        S = math.sqrt(1.0 + R[2, 2] - R[0, 0] - R[1, 1]) * 2.0
        qw = (R[1, 0] - R[0, 1]) / S
        qx = (R[0, 2] + R[2, 0]) / S
        qy = (R[1, 2] + R[2, 1]) / S
        qz = 0.25 * S
    q = np.array([qx, qy, qz, qw], dtype=np.float64)
    q /= np.linalg.norm(q)
    return q.astype(np.float32)


def min_rot_quat(v_from, v_to):
    a = np.array(v_from, dtype=np.float64, copy=True)
    b = np.array(v_to, dtype=np.float64, copy=True)
    a /= np.linalg.norm(a)
    b /= np.linalg.norm(b)
    dot = float(np.clip(np.dot(a, b), -1.0, 1.0))
    if dot > 0.999999999999:
        return np.array([0.0, 0.0, 0.0, 1.0], dtype=np.float64)
    ax = np.cross(a, b)
    nrm = float(np.linalg.norm(ax))
    if nrm < 1e-10:
        ref = np.array([1.0, 0.0, 0.0]) if abs(a[0]) < 0.8 else np.array([0.0, 1.0, 0.0])
        ax = np.cross(a, ref)
        ax /= np.linalg.norm(ax)
        ang = math.pi
    else:
        ax /= nrm
        ang = math.acos(dot)
    h = 0.5 * ang
    s = math.sin(h)
    return np.array([ax[0] * s, ax[1] * s, ax[2] * s, math.cos(h)], dtype=np.float64)


def quat_mul(q1, q2):
    x1, y1, z1, w1 = q1
    x2, y2, z2, w2 = q2
    return np.array([
        w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
        w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
        w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
        w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
    ], dtype=np.float64)


def quat_to_mat3(q):
    x, y, z, w = q
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ], dtype=np.float64)


def nat_to_world(pts):
    arr = np.asarray(pts, dtype=np.float64)
    single = arr.ndim == 1
    if single:
        arr = arr[None, :]
    out = np.empty_like(arr)
    out[:, 0] = arr[:, 0] * SCALE
    out[:, 1] = arr[:, 1] * SCALE
    out[:, 2] = (arr[:, 2] - CZ_RING) * SCALE
    return out[0] if single else out


def world_to_cradle(pts):
    arr = np.asarray(pts, dtype=np.float64)
    single = arr.ndim == 1
    if single:
        arr = arr[None, :]
    cp, sp = math.cos(NATIVE_PITCH_RAD), math.sin(NATIVE_PITCH_RAD)
    out = np.empty_like(arr)
    out[:, 0] = arr[:, 0] - TRUNNION_WORLD[0]
    dy = arr[:, 1] - TRUNNION_WORLD[1]
    dz = arr[:, 2] - TRUNNION_WORLD[2]
    out[:, 1] = dy * cp - dz * sp
    out[:, 2] = dy * sp + dz * cp
    return out[0] if single else out


def nat_to_cradle(pts):
    return world_to_cradle(nat_to_world(pts))


def vec_nat_to_cradle(v, scale=SCALE):
    arr = np.asarray(v, dtype=np.float64) * scale
    single = arr.ndim == 1
    if single:
        arr = arr[None, :]
    cp, sp = math.cos(NATIVE_PITCH_RAD), math.sin(NATIVE_PITCH_RAD)
    out = np.empty_like(arr)
    out[:, 0] = arr[:, 0]
    out[:, 1] = arr[:, 1] * cp - arr[:, 2] * sp
    out[:, 2] = arr[:, 1] * sp + arr[:, 2] * cp
    return out[0] if single else out


def dir_nat_to_cradle(d):
    v = vec_nat_to_cradle(d, scale=1.0)
    if v.ndim == 1:
        return v / np.linalg.norm(v)
    return v / np.maximum(np.linalg.norm(v, axis=1, keepdims=True), 1e-8)


def read_glb_raw(path):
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

    prim = gltf["meshes"][0]["primitives"][0]
    pos = get_acc(prim["attributes"]["POSITION"]).astype(np.float32)
    norm = get_acc(prim["attributes"]["NORMAL"]).astype(np.float32)
    uv = get_acc(prim["attributes"]["TEXCOORD_0"]).astype(np.float32)
    idx = get_acc(prim["indices"]).astype(np.uint32).reshape(-1, 3)
    return gltf, pos, norm, uv, idx, images_raw


def process_textures_sand_tan(images_raw):
    """Preserve original sand-tan PBR look cleanly compressed (2K albedo, 1K MR/normal)."""
    sizes = [(2048, 2048, 88), (1024, 1024, 84), (1024, 1024, 84)]
    out = []
    for idx_i, (w, h, q) in enumerate(sizes):
        im = Image.open(io.BytesIO(images_raw[idx_i])).convert("RGB").resize((w, h), Image.Resampling.LANCZOS)
        b_io = io.BytesIO()
        im.save(b_io, format="JPEG", quality=q, optimize=True)
        out.append(b_io.getvalue())
    return out


def filter_small_welded_mask(orig_pos, tris, face_mask, min_faces=150):
    f_ids = np.where(face_mask)[0]
    if len(f_ids) == 0:
        return face_mask
    sub_t = tris[f_ids]
    uniq_v, inv_v = np.unique(sub_t.ravel(), return_inverse=True)
    vp = np.ascontiguousarray(orig_pos[uniq_v], dtype=np.float32)
    _, _, w_inv = np.unique(vp.view(np.dtype((np.void, 12))).ravel(), return_index=True, return_inverse=True)
    t_w = w_inv[inv_v].reshape(-1, 3)
    n_w = int(w_inv.max()) + 1
    edges = np.vstack([t_w[:, [0, 1]], t_w[:, [1, 2]], t_w[:, [2, 0]]])
    adj = coo_matrix(
        (np.ones(len(edges) * 2, dtype=np.int8), (np.r_[edges[:, 0], edges[:, 1]], np.r_[edges[:, 1], edges[:, 0]])),
        shape=(n_w, n_w),
    ).tocsr()
    _, v_comp = connected_components(adj, directed=False)
    f_comp = v_comp[t_w[:, 0]]
    comp_sizes = np.bincount(f_comp)
    keep = comp_sizes[f_comp] >= min_faces
    out_mask = np.zeros_like(face_mask)
    out_mask[f_ids[keep]] = True
    return out_mask


def decimate_part_crackfree(p, u, tris, cell_m, uv_quant=28.0):
    if len(tris) == 0:
        return (
            np.zeros((0, 3), dtype=np.float32),
            np.zeros((0, 2), dtype=np.float32),
            np.zeros((0, 3), dtype=np.uint32),
        )
    used_v, remapped = np.unique(tris.reshape(-1), return_inverse=True)
    remapped = remapped.reshape(-1, 3)
    vp = p[used_v]
    vu = u[used_v]

    gp = np.floor(vp / cell_m).astype(np.int64)
    _, inv_xyz = np.unique(gp, axis=0, return_inverse=True)
    m_xyz = int(inv_xyz.max()) + 1

    counts_xyz = np.bincount(inv_xyz, minlength=m_xyz).astype(np.float32)[:, None]
    shared_p = np.zeros((m_xyz, 3), dtype=np.float32)
    for k in range(3):
        shared_p[:, k] = np.bincount(inv_xyz, weights=vp[:, k], minlength=m_xyz)
    shared_p /= counts_xyz

    gu = np.floor(vu * uv_quant).astype(np.int64)
    keys_vtx = np.column_stack([inv_xyz, gu])
    _, inv_vtx = np.unique(keys_vtx, axis=0, return_inverse=True)
    m_vtx = int(inv_vtx.max()) + 1

    out_p = np.zeros((m_vtx, 3), dtype=np.float32)
    for k in range(3):
        out_p[:, k] = np.bincount(inv_vtx, weights=shared_p[inv_xyz, k], minlength=m_vtx)
    counts_vtx = np.bincount(inv_vtx, minlength=m_vtx).astype(np.float32)[:, None]
    out_p /= counts_vtx

    out_u = np.zeros((m_vtx, 2), dtype=np.float32)
    for k in range(2):
        out_u[:, k] = np.bincount(inv_vtx, weights=vu[:, k], minlength=m_vtx)
    out_u /= counts_vtx

    new_tris = inv_vtx[remapped].astype(np.uint32)
    c0, c1, c2 = new_tris[:, 0], new_tris[:, 1], new_tris[:, 2]
    keep = (c0 != c1) & (c1 != c2) & (c0 != c2)
    new_tris = new_tris[keep]
    v0, v1, v2 = out_p[new_tris[:, 0]], out_p[new_tris[:, 1]], out_p[new_tris[:, 2]]
    area2 = np.linalg.norm(np.cross(v1 - v0, v2 - v0), axis=1)
    new_tris = new_tris[area2 > 1e-7]
    return out_p, out_u, new_tris


def filter_small_islands(pos, uv, tris, min_verts):
    if len(tris) == 0 or min_verts <= 1:
        return pos, uv, tris
    q = np.round(pos * 200.0).astype(np.int64)
    _, inv = np.unique(q, axis=0, return_inverse=True)
    tri_u = inv[tris]
    n_u = int(inv.max()) + 1
    adj = [[] for _ in range(n_u)]
    for a, b, c in tri_u:
        adj[a].append(b); adj[a].append(c)
        adj[b].append(a); adj[b].append(c)
        adj[c].append(a); adj[c].append(b)
    vis = np.zeros(n_u, dtype=bool)
    keep_u = np.zeros(n_u, dtype=bool)
    for i in range(n_u):
        if vis[i]:
            continue
        dq = deque([i])
        vis[i] = True
        comp = []
        while dq:
            u = dq.popleft()
            comp.append(u)
            for v in adj[u]:
                if not vis[v]:
                    vis[v] = True
                    dq.append(v)
        if len(comp) >= min_verts:
            keep_u[comp] = True
    f_tris = tris[keep_u[tri_u[:, 0]]]
    if len(f_tris) == 0:
        return pos, uv, tris
    used_v, remapped = np.unique(f_tris, return_inverse=True)
    return pos[used_v], uv[used_v], remapped.reshape(-1, 3).astype(np.uint32)


def smooth_surface_taubin(pos, tris, iters=3, lam=0.33, mu=-0.34):
    if len(tris) == 0 or iters <= 0:
        return pos
    q = np.round(pos * 1000.0).astype(np.int64)
    _, inv = np.unique(q, axis=0, return_inverse=True)
    n_w = int(inv.max()) + 1
    w_pos = np.zeros((n_w, 3), dtype=np.float32)
    counts = np.bincount(inv, minlength=n_w).astype(np.float32)[:, None]
    for k in range(3):
        w_pos[:, k] = np.bincount(inv, weights=pos[:, k], minlength=n_w) / np.maximum(counts[:, 0], 1.0)

    w_tris = inv[tris]
    edges = np.vstack([w_tris[:, [0, 1]], w_tris[:, [1, 2]], w_tris[:, [2, 0]]])
    uniq_e, e_counts = np.unique(np.sort(edges, axis=1), axis=0, return_counts=True)

    v0, v1, v2 = w_pos[w_tris[:, 0]], w_pos[w_tris[:, 1]], w_pos[w_tris[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    fn_len = np.linalg.norm(fn, axis=1, keepdims=True)
    fn_unit = np.where(fn_len > 1e-8, fn / np.maximum(fn_len, 1e-8), np.array([[0.0, 1.0, 0.0]], dtype=np.float32))

    nbr_src = np.concatenate([uniq_e[:, 0], uniq_e[:, 1]])
    nbr_dst = np.concatenate([uniq_e[:, 1], uniq_e[:, 0]])
    pinned = np.zeros(n_w, dtype=bool)
    bd_edges = uniq_e[e_counts == 1]
    if len(bd_edges) > 0:
        pinned[bd_edges[:, 0]] = True
        pinned[bd_edges[:, 1]] = True

    t_cos = np.cos(math.radians(38.0))
    vn_sum = np.zeros((n_w, 3), dtype=np.float32)
    for c_idx in range(3):
        for k in range(3):
            np.add.at(vn_sum[:, k], w_tris[:, c_idx], fn[:, k])
    vn_len = np.linalg.norm(vn_sum, axis=1, keepdims=True)
    vn_unit = np.where(vn_len > 1e-8, vn_sum / np.maximum(vn_len, 1e-8), np.array([[0.0, 1.0, 0.0]], dtype=np.float32))
    for c_idx in range(3):
        dots = (fn_unit * vn_unit[w_tris[:, c_idx]]).sum(axis=1)
        pinned[w_tris[dots < t_cos, c_idx]] = True

    deg = np.bincount(nbr_src, minlength=n_w).astype(np.float32)
    valid_deg = np.maximum(deg, 1.0)[:, None]
    free = (~pinned) & (deg > 0)

    for _ in range(iters):
        for factor in (lam, mu):
            avg = np.zeros_like(w_pos)
            for k in range(3):
                np.add.at(avg[:, k], nbr_src, w_pos[nbr_dst, k])
            avg /= valid_deg
            w_pos[free] += ((avg - w_pos) * factor)[free]
    return w_pos[inv].astype(np.float32)


def recompute_smooth_normals(pos, uv, tris, crease_deg=30.0):
    if len(tris) == 0:
        return pos, np.zeros_like(pos), uv, tris
    cos_thresh = math.cos(math.radians(crease_deg))
    q = np.round(pos * 1000.0).astype(np.int64)
    _, w_inv = np.unique(q, axis=0, return_inverse=True)

    p0, p1, p2 = pos[tris[:, 0]], pos[tris[:, 1]], pos[tris[:, 2]]
    face_vec = np.cross(p1 - p0, p2 - p0)
    face_len = np.linalg.norm(face_vec, axis=1, keepdims=True)
    face_unit = np.where(face_len > 1e-8, face_vec / np.maximum(face_len, 1e-8), np.array([[0.0, 1.0, 0.0]], dtype=np.float32))

    n_tris = len(tris)
    tri_corners = np.arange(n_tris * 3, dtype=np.int32)
    tri_ids = tri_corners // 3
    orig_v_ids = tris.reshape(-1)
    w_ids = w_inv[orig_v_ids]

    order = np.argsort(w_ids, kind="mergesort")
    sorted_w = w_ids[order]
    sorted_corners = tri_corners[order]

    breaks = np.flatnonzero(np.diff(sorted_w)) + 1
    starts = np.concatenate([[0], breaks])
    ends = np.concatenate([breaks, [len(sorted_w)]])

    corner_norm = np.zeros((n_tris * 3, 3), dtype=np.float32)
    corner_smooth_gid = np.empty(n_tris * 3, dtype=np.int32)
    next_gid = 0

    for s, e in zip(starts, ends):
        if e - s == 1:
            c0 = sorted_corners[s]
            corner_norm[c0] = face_unit[tri_ids[c0]]
            corner_smooth_gid[c0] = next_gid
            next_gid += 1
            continue
        cs = sorted_corners[s:e]
        t_list = tri_ids[cs]
        f_u = face_unit[t_list]
        f_w = face_vec[t_list]
        m = len(cs)
        visited = [False] * m
        for i in range(m):
            if visited[i]:
                continue
            dq = [i]
            visited[i] = True
            grp = [i]
            while dq:
                cur = dq.pop()
                dots = f_u @ f_u[cur]
                for j in range(m):
                    if not visited[j] and dots[j] >= cos_thresh:
                        visited[j] = True
                        dq.append(j)
                        grp.append(j)
            n_sum = f_w[grp].sum(axis=0)
            nl = float(np.linalg.norm(n_sum))
            n_fin = (n_sum / nl) if nl > 1e-8 else f_u[grp[0]]
            for idx_g in grp:
                c_id = cs[idx_g]
                corner_norm[c_id] = n_fin
                corner_smooth_gid[c_id] = next_gid
            next_gid += 1

    key_pairs = np.column_stack([orig_v_ids, corner_smooth_gid])
    _, unique_idx, inv_corner = np.unique(key_pairs, axis=0, return_index=True, return_inverse=True)
    out_pos = pos[orig_v_ids[unique_idx]].astype(np.float32)
    out_uv = uv[orig_v_ids[unique_idx]].astype(np.float32)
    out_norm = corner_norm[unique_idx].astype(np.float32)
    out_tris = inv_corner.reshape(-1, 3).astype(np.uint32)
    return out_pos, out_norm, out_uv, out_tris


class MeshBuilder:
    """Clean procedural manifold mesh builder with outward normals & CCW winding."""

    def __init__(self):
        self.verts = []
        self.norms = []
        self.tris = []
        self.vert_count = 0

    def _add_part(self, v, n, t):
        base = self.vert_count
        self.verts.append(v.astype(np.float32))
        self.norms.append(n.astype(np.float32))
        self.tris.append(t.astype(np.uint32) + base)
        self.vert_count += len(v)

    def build(self):
        V = np.vstack(self.verts).astype(np.float32)
        N = np.vstack(self.norms).astype(np.float32)
        L = np.linalg.norm(N, axis=1, keepdims=True)
        N = np.where(L > 1e-8, N / L, np.array([[0, 1, 0]], dtype=np.float32))
        F = np.vstack(self.tris).astype(np.uint32).ravel()
        return V, N, F

    @staticmethod
    def _ortho_basis(axis):
        axis = np.asarray(axis, dtype=np.float64)
        axis = axis / np.linalg.norm(axis)
        ref = np.array([0.0, 1.0, 0.0]) if abs(axis[1]) < 0.9 else np.array([1.0, 0.0, 0.0])
        u = np.cross(ref, axis)
        u /= np.linalg.norm(u)
        v = np.cross(axis, u)
        v /= np.linalg.norm(v)
        return u, v, axis

    def add_cylinder_frustum(self, p0, p1, r0, r1=None, segs=32, cap0=True, cap1=True):
        if r1 is None:
            r1 = r0
        p0 = np.asarray(p0, dtype=np.float64)
        p1 = np.asarray(p1, dtype=np.float64)
        vec = p1 - p0
        length = float(np.linalg.norm(vec))
        assert length > 1e-7
        u, v, w = self._ortho_basis(vec)
        thetas = np.linspace(0.0, 2.0 * math.pi, segs, endpoint=False)
        radial = np.cos(thetas)[:, None] * u[None, :] + np.sin(thetas)[:, None] * v[None, :]
        slope = (r0 - r1) / length
        side_n = radial + slope * w[None, :]
        side_n /= np.linalg.norm(side_n, axis=1, keepdims=True)
        ring0 = p0[None, :] + r0 * radial
        ring1 = p1[None, :] + r1 * radial
        verts = np.vstack([ring0, ring1])
        norms = np.vstack([side_n, side_n])
        tris = []
        for i in range(segs):
            j = (i + 1) % segs
            tris.append([i, j, segs + j])
            tris.append([i, segs + j, segs + i])
        self._add_part(verts, norms, np.array(tris, dtype=np.uint32))
        if cap0 and r0 > 1e-6:
            cv = np.vstack([p0[None, :], ring0])
            cn = np.tile((-w)[None, :], (segs + 1, 1))
            ct = [[0, 1 + ((i + 1) % segs), 1 + i] for i in range(segs)]
            self._add_part(cv, cn, np.array(ct, dtype=np.uint32))
        if cap1 and r1 > 1e-6:
            cv = np.vstack([p1[None, :], ring1])
            cn = np.tile(w[None, :], (segs + 1, 1))
            ct = [[0, 1 + i, 1 + ((i + 1) % segs)] for i in range(segs)]
            self._add_part(cv, cn, np.array(ct, dtype=np.uint32))

    def add_sphere(self, center, radius, stacks=12, slices=20):
        c = np.asarray(center, dtype=np.float64)
        verts, norms, tris = [], [], []
        for i in range(stacks + 1):
            phi = math.pi * i / stacks
            sp, cp = math.sin(phi), math.cos(phi)
            for j in range(slices):
                th = 2.0 * math.pi * j / slices
                nx, ny, nz = sp * math.cos(th), cp, sp * math.sin(th)
                norms.append([nx, ny, nz])
                verts.append([c[0] + radius * nx, c[1] + radius * ny, c[2] + radius * nz])
        for i in range(stacks):
            for j in range(slices):
                jn = (j + 1) % slices
                a, b, d, e = i * slices + j, i * slices + jn, (i + 1) * slices + j, (i + 1) * slices + jn
                if i > 0:
                    tris.append([a, b, e])
                if i < stacks - 1:
                    tris.append([a, e, d])
        self._add_part(np.array(verts), np.array(norms), np.array(tris, dtype=np.uint32))

    def add_torus(self, center, axis, R_major, r_minor, seg_u=48, seg_v=20):
        c = np.asarray(center, dtype=np.float64)
        u, v, w = self._ortho_basis(axis)
        verts, norms = [], []
        for iu in range(seg_u):
            phi = 2.0 * math.pi * iu / seg_u
            radial = math.cos(phi) * u + math.sin(phi) * v
            ring_c = c + R_major * radial
            for iv in range(seg_v):
                psi = 2.0 * math.pi * iv / seg_v
                n = math.cos(psi) * radial + math.sin(psi) * w
                verts.append(ring_c + r_minor * n)
                norms.append(n)
        tris = []
        for iu in range(seg_u):
            iun = (iu + 1) % seg_u
            for iv in range(seg_v):
                ivn = (iv + 1) % seg_v
                a, b, d, e = iu * seg_v + iv, iun * seg_v + iv, iu * seg_v + ivn, iun * seg_v + ivn
                tris.append([a, b, e])
                tris.append([a, e, d])
        self._add_part(np.array(verts), np.array(norms), np.array(tris, dtype=np.uint32))

    def add_box(self, bmin, bmax):
        self.add_oriented_box(
            0.5 * (np.asarray(bmin) + np.asarray(bmax)),
            np.array([1.0, 0.0, 0.0]),
            np.array([0.0, 1.0, 0.0]),
            np.array([0.0, 0.0, 1.0]),
            0.5 * (np.asarray(bmax) - np.asarray(bmin)),
        )

    def add_oriented_box(self, center, ax_x, ax_y, ax_z, half_ext):
        c = np.asarray(center, dtype=np.float64)
        ux = np.asarray(ax_x, dtype=np.float64); ux /= np.linalg.norm(ux)
        uy = np.asarray(ax_y, dtype=np.float64); uy /= np.linalg.norm(uy)
        uz = np.asarray(ax_z, dtype=np.float64); uz /= np.linalg.norm(uz)
        if np.dot(np.cross(ux, uy), uz) < 0:
            ux = -ux
        hx, hy, hz = half_ext

        def pt(sx, sy, sz):
            return c + sx * hx * ux + sy * hy * uy + sz * hz * uz

        faces = [
            ([pt(1, -1, -1), pt(1, 1, -1), pt(1, 1, 1), pt(1, -1, 1)], ux),
            ([pt(-1, -1, 1), pt(-1, 1, 1), pt(-1, 1, -1), pt(-1, -1, -1)], -ux),
            ([pt(-1, 1, -1), pt(-1, 1, 1), pt(1, 1, 1), pt(1, 1, -1)], uy),
            ([pt(-1, -1, 1), pt(-1, -1, -1), pt(1, -1, -1), pt(1, -1, 1)], -uy),
            ([pt(-1, -1, 1), pt(1, -1, 1), pt(1, 1, 1), pt(-1, 1, 1)], uz),
            ([pt(1, -1, -1), pt(-1, -1, -1), pt(-1, 1, -1), pt(1, 1, -1)], -uz),
        ]
        for pts, n in faces:
            self._add_part(
                np.array(pts, dtype=np.float64),
                np.tile(n[None, :], (4, 1)),
                np.array([[0, 1, 2], [0, 2, 3]], dtype=np.uint32),
            )

    def add_extruded_profile(self, slices_pts_and_s, ax_s, ax_lat, ax_vert):
        ax_s = np.asarray(ax_s, dtype=np.float64); ax_s /= np.linalg.norm(ax_s)
        ax_l = np.asarray(ax_lat, dtype=np.float64); ax_l /= np.linalg.norm(ax_l)
        ax_v = np.asarray(ax_vert, dtype=np.float64); ax_v /= np.linalg.norm(ax_v)
        poly0 = np.asarray(slices_pts_and_s[0][1], dtype=np.float64)
        area2 = sum(poly0[i, 0] * poly0[(i + 1) % len(poly0), 1] - poly0[(i + 1) % len(poly0), 0] * poly0[i, 1] for i in range(len(poly0)))
        flip_poly = area2 < 0
        handed = np.dot(np.cross(ax_l, ax_v), ax_s)
        M = len(poly0)
        for k in range(len(slices_pts_and_s) - 1):
            s0, pts0 = slices_pts_and_s[k]
            s1, pts1 = slices_pts_and_s[k + 1]
            p0 = np.asarray(pts0, dtype=np.float64)
            p1 = np.asarray(pts1, dtype=np.float64)
            if flip_poly:
                p0 = p0[::-1]
                p1 = p1[::-1]
            for i in range(M):
                j = (i + 1) % M
                A = s0 * ax_s + p0[i, 0] * ax_l + p0[i, 1] * ax_v
                B = s0 * ax_s + p0[j, 0] * ax_l + p0[j, 1] * ax_v
                C = s1 * ax_s + p1[j, 0] * ax_l + p1[j, 1] * ax_v
                D = s1 * ax_s + p1[i, 0] * ax_l + p1[i, 1] * ax_v
                n = np.cross(B - A, D - A) if handed > 0 else np.cross(D - A, B - A)
                nl = np.linalg.norm(n)
                if nl < 1e-11:
                    continue
                n /= nl
                q_verts = np.array([A, B, C, D]) if handed > 0 else np.array([A, D, C, B])
                self._add_part(q_verts, np.tile(n[None, :], (4, 1)), np.array([[0, 1, 2], [0, 2, 3]], dtype=np.uint32))

        for end_idx, cap_dir in [(0, -1.0), (-1, +1.0)]:
            s_e, pts_e = slices_pts_and_s[end_idx]
            pe = np.asarray(pts_e, dtype=np.float64)
            if flip_poly:
                pe = pe[::-1]
            poly_2d = pe.copy()
            inds = list(range(len(poly_2d)))
            cap_tris_local = []
            guard = 0
            while len(inds) >= 3 and guard < 200:
                guard += 1
                clipped = False
                for ii in range(len(inds)):
                    ia, ib, ic = inds[(ii - 1) % len(inds)], inds[ii], inds[(ii + 1) % len(inds)]
                    va, vb, vc = poly_2d[ia], poly_2d[ib], poly_2d[ic]
                    cross2 = (vb[0] - va[0]) * (vc[1] - va[1]) - (vb[1] - va[1]) * (vc[0] - va[0])
                    if cross2 <= 1e-12:
                        continue
                    inside = False
                    for other in inds:
                        if other in (ia, ib, ic):
                            continue
                        p = poly_2d[other]
                        c1 = (vb[0] - va[0]) * (p[1] - va[1]) - (vb[1] - va[1]) * (p[0] - va[0])
                        c2 = (vc[0] - vb[0]) * (p[1] - vb[1]) - (vc[1] - vb[1]) * (p[0] - vb[0])
                        c3 = (va[0] - vc[0]) * (p[1] - vc[1]) - (va[1] - vc[1]) * (p[0] - vc[0])
                        if c1 >= -1e-12 and c2 >= -1e-12 and c3 >= -1e-12:
                            inside = True
                            break
                    if not inside:
                        cap_tris_local.append([ia, ib, ic])
                        inds.pop(ii)
                        clipped = True
                        break
                if not clipped:
                    break
            pts_3d = s_e * ax_s + poly_2d[:, 0:1] * ax_l + poly_2d[:, 1:2] * ax_v
            n_cap = cap_dir * ax_s
            tris_arr = []
            for t in cap_tris_local:
                vA, vB, vC = pts_3d[t[0]], pts_3d[t[1]], pts_3d[t[2]]
                tris_arr.append([t[0], t[2], t[1]] if np.dot(np.cross(vB - vA, vC - vA), n_cap) < 0 else t)
            if tris_arr:
                self._add_part(pts_3d, np.tile(n_cap[None, :], (len(pts_3d), 1)), np.array(tris_arr, dtype=np.uint32))

    def add_annular_tube(self, p0, p1, r_in, r_out, segs=36):
        p0 = np.asarray(p0, dtype=np.float64)
        p1 = np.asarray(p1, dtype=np.float64)
        u, v, w = self._ortho_basis(p1 - p0)
        th = np.linspace(0.0, 2.0 * math.pi, segs, endpoint=False)
        rad = np.cos(th)[:, None] * u[None, :] + np.sin(th)[:, None] * v[None, :]
        r0_out, r1_out = p0 + r_out * rad, p1 + r_out * rad
        r0_in, r1_in = p0 + r_in * rad, p1 + r_in * rad
        tris_out, tris_in, tris_c0, tris_c1 = [], [], [], []
        for i in range(segs):
            j = (i + 1) % segs
            tris_out.extend([[i, j, segs + j], [i, segs + j, segs + i]])
            tris_in.extend([[i, segs + j, j], [i, segs + i, segs + j]])
            tris_c0.extend([[i, segs + j, j], [i, segs + i, segs + j]])
            tris_c1.extend([[i, j, segs + j], [i, segs + j, segs + i]])
        self._add_part(np.vstack([r0_out, r1_out]), np.vstack([rad, rad]), np.array(tris_out, dtype=np.uint32))
        self._add_part(np.vstack([r0_in, r1_in]), np.vstack([-rad, -rad]), np.array(tris_in, dtype=np.uint32))
        self._add_part(np.vstack([r0_out, r0_in]), np.tile((-w)[None, :], (2 * segs, 1)), np.array(tris_c0, dtype=np.uint32))
        self._add_part(np.vstack([r1_out, r1_in]), np.tile((+w)[None, :], (2 * segs, 1)), np.array(tris_c1, dtype=np.uint32))

    def add_arc_annular_rib(self, p0, p1, r_in, r_out, ax_u, ax_v, a0, a1, segs=10):
        """Add an open-sector annular cylindrical rib with closed caps on all 6 faces and strictly outward normals."""
        p0 = np.asarray(p0, dtype=np.float64)
        p1 = np.asarray(p1, dtype=np.float64)
        w = p1 - p0
        w /= np.linalg.norm(w)
        u = np.asarray(ax_u, dtype=np.float64); u /= np.linalg.norm(u)
        v = np.asarray(ax_v, dtype=np.float64); v /= np.linalg.norm(v)
        if np.dot(np.cross(u, v), w) < 0.0:
            v = -v
        thetas = np.linspace(a0, a1, segs + 1)
        rad = np.cos(thetas)[:, None] * u[None, :] + np.sin(thetas)[:, None] * v[None, :]
        n_pts = segs + 1
        r0_out, r1_out = p0 + r_out * rad, p1 + r_out * rad
        r0_in, r1_in = p0 + r_in * rad, p1 + r_in * rad
        t_out, t_in, t_c0, t_c1 = [], [], [], []
        for i in range(segs):
            j = i + 1
            t_out.extend([[i, j, n_pts + j], [i, n_pts + j, n_pts + i]])
            t_in.extend([[i, n_pts + j, j], [i, n_pts + i, n_pts + j]])
            t_c0.extend([[i, n_pts + i, n_pts + j], [i, n_pts + j, j]])
            t_c1.extend([[i, j, n_pts + j], [i, n_pts + j, n_pts + i]])
        self._add_part(np.vstack([r0_out, r1_out]), np.vstack([rad, rad]), np.array(t_out, dtype=np.uint32))
        self._add_part(np.vstack([r0_in, r1_in]), np.vstack([-rad, -rad]), np.array(t_in, dtype=np.uint32))
        self._add_part(np.vstack([r0_out, r0_in]), np.tile((-w)[None, :], (2 * n_pts, 1)), np.array(t_c0, dtype=np.uint32))
        self._add_part(np.vstack([r1_out, r1_in]), np.tile((+w)[None, :], (2 * n_pts, 1)), np.array(t_c1, dtype=np.uint32))

        t0 = -(-math.sin(a0) * u + math.cos(a0) * v)
        t1 = -math.sin(a1) * u + math.cos(a1) * v
        self._add_part(
            np.array([r0_out[0], r1_out[0], r1_in[0], r0_in[0]], dtype=np.float64),
            np.tile(t0[None, :], (4, 1)),
            np.array([[0, 1, 2], [0, 2, 3]], dtype=np.uint32),
        )
        self._add_part(
            np.array([r0_out[-1], r0_in[-1], r1_in[-1], r1_out[-1]], dtype=np.float64),
            np.tile(t1[None, :], (4, 1)),
            np.array([[0, 1, 2], [0, 2, 3]], dtype=np.uint32),
        )


def verify_builder_normals(name, V, N, F):
    tris = F.reshape(-1, 3)
    e1 = V[tris[:, 1]] - V[tris[:, 0]]
    e2 = V[tris[:, 2]] - V[tris[:, 0]]
    fn = np.cross(e1, e2)
    areas = np.linalg.norm(fn, axis=1)
    good = areas > 1e-12
    vn_avg = N[tris[good]].mean(axis=1)
    dots = np.sum(fn[good] * vn_avg, axis=1)
    flipped = int(np.sum(dots <= 0))
    assert flipped == 0, f"{name} has {flipped} flipped triangles!"


def transform_builder_to_world_or_cradle(V, N, F, to_cradle=True, local_zero_centered=False, offset_out=None):
    pos = np.asarray(V, dtype=np.float64)
    nrm = np.asarray(N, dtype=np.float64)
    if to_cradle:
        if local_zero_centered:
            pos = vec_nat_to_cradle(pos, scale=SCALE)
        else:
            pos = nat_to_cradle(pos)
            if offset_out is not None:
                pos = pos - np.asarray(offset_out, dtype=np.float64)
        nrm = dir_nat_to_cradle(nrm)
    else:
        if local_zero_centered:
            pos = pos * SCALE
        else:
            pos = nat_to_world(pos)
            if offset_out is not None:
                pos = pos - np.asarray(offset_out, dtype=np.float64)
    nrm = nrm / np.maximum(np.linalg.norm(nrm, axis=1, keepdims=True), 1e-8)
    uv = np.zeros((len(pos), 2), dtype=np.float32)
    tris = np.asarray(F, dtype=np.uint32).reshape(-1, 3)
    return pos.astype(np.float32), nrm.astype(np.float32), uv, tris


def _cubic_bezier_pts(p0, p1, p2, p3, n=17):
    ts = np.linspace(0.0, 1.0, n)
    return np.array([((1.0 - t) ** 3) * p0 + 3.0 * ((1.0 - t) ** 2) * t * p1 + 3.0 * (1.0 - t) * (t ** 2) * p2 + (t ** 3) * p3 for t in ts], dtype=np.float64)


def _add_hex_bolt(mb, center, axis, radius, height):
    ax_u = np.asarray(axis, dtype=np.float64)
    ax_u /= np.linalg.norm(ax_u)
    h2 = 0.5 * height
    mb.add_cylinder_frustum(center - h2 * ax_u, center + h2 * ax_u, radius, radius, segs=6)


def _add_tube_curve(mb, pts, radius, segs=12):
    for i in range(len(pts) - 1):
        if float(np.linalg.norm(pts[i + 1] - pts[i])) > 1e-6:
            mb.add_cylinder_frustum(pts[i], pts[i + 1], radius, radius, segs=segs)
        if 0 < i < len(pts) - 1:
            mb.add_sphere(pts[i], radius * 1.01, stacks=6, slices=segs)


def build_left_elevation_handwheel(hub_nat):
    mb = MeshBuilder()
    cx, cy, cz = hub_nat
    axis = np.array([1.0, 0.0, 0.0])
    R_rim, r_rim = 0.0222, 0.0018
    mb.add_torus([cx, cy, cz], axis, R_rim, r_rim, seg_u=48, seg_v=20)
    mb.add_cylinder_frustum([cx - 0.0025, cy, cz], [cx + 0.0030, cy, cz], 0.0046, 0.0042, segs=28)
    mb.add_cylinder_frustum([cx + 0.0030, cy, cz], [cx + 0.0052, cy, cz], 0.0028, 0.0024, segs=20)
    mb.add_cylinder_frustum([0.0815, cy, cz], [0.0868, cy, cz], 0.0068, 0.0062, segs=28)
    mb.add_cylinder_frustum([0.0868, cy, cz], [cx - 0.0020, cy, cz], 0.0042, 0.0038, segs=24)

    base_ang = math.radians(35.0)
    crank_dir = None
    for k in range(3):
        ang = base_ang + k * (2.0 * math.pi / 3.0)
        dy, dz = math.cos(ang), math.sin(ang)
        mb.add_cylinder_frustum([cx, cy + 0.0036 * dy, cz + 0.0036 * dz], [cx, cy + R_rim * dy, cz + R_rim * dz], 0.0016, 0.0013, segs=16, cap0=False, cap1=False)
        if k == 0:
            crank_dir = (dy, dz)
    dy0, dz0 = crank_dir
    cy0, cz0 = cy + R_rim * dy0, cz + R_rim * dz0
    mb.add_cylinder_frustum([cx - 0.0005, cy0, cz0], [cx + 0.0025, cy0, cz0], 0.0022, 0.0022, segs=18)
    mb.add_cylinder_frustum([cx + 0.0025, cy0, cz0], [cx + 0.0115, cy0, cz0], 0.0015, 0.0021, segs=18)
    mb.add_sphere([cx + 0.0115, cy0, cz0], 0.0021, stacks=10, slices=18)
    V, N, F = mb.build()
    verify_builder_normals("Fix_Left_Elevation_Handwheel", V, N, F)
    return V, N, F


def build_interrupted_screw_breech(axes0, s_front=S_FRONT_LOAD):
    """Build authentic M777A2 Welin interrupted-thread screw breech plug + carrier + obturator in hinge-local coords."""
    c, d, e_l, e_v = axes0["point"], axes0["dir"], axes0["e_l"], axes0["e_v"]

    def btw(sv, lv, vv):
        return c + sv * d + lv * e_l + vv * e_v

    s_hinge = s_front - 0.0035
    v_hinge = +0.0278
    dv_bore = -v_hinge
    hinge_nat = btw(s_hinge, 0.0, v_hinge)

    def pt(ds, dl, dv):
        return (btw(s_hinge + ds, dl, v_hinge + dv) - hinge_nat)

    mb_charcoal = MeshBuilder()
    mb_gunmetal = MeshBuilder()
    mb_steel = MeshBuilder()

    # A. Carrier backplate, top hinge neck/knuckle, left-cheek handle boss & rear firing-lock housing (mat 2)
    mb_charcoal.add_cylinder_frustum(pt(-0.0065, 0.0, dv_bore), pt(+0.0032, 0.0, dv_bore), 0.0246, 0.0246, segs=36)
    mb_charcoal.add_oriented_box(pt(-0.0012, 0.0, 0.5 * dv_bore + 0.0010), d, e_l, e_v, (0.0052, 0.0072, 0.0160))
    mb_charcoal.add_cylinder_frustum(pt(0.0, -0.0072, 0.0), pt(0.0, +0.0072, 0.0), 0.0050, 0.0050, segs=24)
    # Rear percussion firing-lock housing + firing spindle shroud
    mb_charcoal.add_oriented_box(pt(-0.0105, 0.0, dv_bore), d, e_l, e_v, (0.0050, 0.0124, 0.0108))
    mb_charcoal.add_cylinder_frustum(pt(-0.0172, 0.0, dv_bore), pt(-0.0145, 0.0, dv_bore), 0.0046, 0.0054, segs=20)
    # Left-cheek (-e_l = +X) solid boss lug for Fix_Breech_Cover_Handle (zero air gap, upper-left clear zone)
    dv_boss = dv_bore + 0.0158
    mb_charcoal.add_cylinder_frustum(pt(-0.0030, -0.0195, dv_boss), pt(-0.0030, -0.0246, dv_boss), 0.0044, 0.0040, segs=20)
    # Tapered dark obturator collar ahead of screw drum
    mb_charcoal.add_cylinder_frustum(pt(+0.0156, 0.0, dv_bore), pt(+0.0195, 0.0, dv_bore), 0.0124, 0.0108, segs=28)

    # B. Conical interrupted-thread Welin screw plug (6 crisp ribs across 4 threaded sectors, mat 5)
    mb_gunmetal.add_cylinder_frustum(pt(+0.0025, 0.0, dv_bore), pt(+0.0042, 0.0, dv_bore), 0.0180, 0.0176, segs=40)
    mb_gunmetal.add_cylinder_frustum(pt(+0.0028, 0.0, dv_bore), pt(+0.0156, 0.0, dv_bore), 0.0152, 0.0138, segs=48)
    for k in range(6):
        sa = 0.0044 + k * 0.0018
        sb = sa + 0.00105
        tf = (0.5 * (sa + sb) - 0.0044) / 0.0105
        r_in_r = 0.0150 - 0.0013 * tf
        r_out_r = 0.0172 - 0.0016 * tf
        for deg_c in (45.0, 135.0, 225.0, 315.0):
            a0 = math.radians(deg_c - 23.0)
            a1 = math.radians(deg_c + 23.0)
            mb_gunmetal.add_arc_annular_rib(
                pt(sa, 0.0, dv_bore),
                pt(sb, 0.0, dv_bore),
                r_in_r,
                r_out_r,
                e_v,
                e_l,
                a0,
                a1,
                segs=8,
            )

    # C. Steel obturator mushroom pad, twin retaining bolts, top hinge pin & rear hex bolts (mat 3)
    mb_steel.add_cylinder_frustum(pt(+0.0195, 0.0, dv_bore), pt(+0.0226, 0.0, dv_bore), 0.0108, 0.0090, segs=28)
    mb_steel.add_cylinder_frustum(pt(+0.0226, 0.0, dv_bore), pt(+0.0242, 0.0, dv_bore), 0.0086, 0.0084, segs=24)
    for l_bolt in (-0.0056, +0.0056):
        mb_steel.add_cylinder_frustum(
            pt(+0.0172, l_bolt, dv_bore - 0.0066),
            pt(+0.0205, l_bolt, dv_bore - 0.0066),
            0.0015,
            0.0015,
            segs=12,
        )
    mb_steel.add_cylinder_frustum(pt(0.0, -0.0145, 0.0), pt(0.0, +0.0145, 0.0), 0.0024, 0.0024, segs=18)
    for l_hb in (-0.0090, +0.0090):
        for dv_hb in (-0.0072, +0.0072):
            _add_hex_bolt(mb_steel, pt(-0.0156, l_hb, dv_bore + dv_hb), -d, 0.0016, 0.0012)

    p_ch = mb_charcoal.build()
    p_gm = mb_gunmetal.build()
    p_st = mb_steel.build()
    verify_builder_normals("Fix_Breech_Screw_Charcoal", *p_ch)
    verify_builder_normals("Fix_Breech_Screw_Gunmetal", *p_gm)
    verify_builder_normals("Fix_Breech_Screw_Steel", *p_st)
    return hinge_nat, p_ch, p_gm, p_st


def build_breech_cover_handle_on_carrier(axes0, cover_hinge_nat):
    """Build compact operating lever directly bolted onto carrier left boss with strict left-cylinder clearance."""
    d, e_l, e_v = axes0["dir"], axes0["e_l"], axes0["e_v"]
    dv_boss = -0.0278 + 0.0158
    lever_pivot_rel_nat = (-0.0030) * d + (-0.0242) * e_l + dv_boss * e_v

    def lpt(ds, dl, dv):
        return ds * d + dl * e_l + dv * e_v

    mb = MeshBuilder()
    # Pivot collar & shaft seated into carrier left cheek boss (gap-free)
    mb.add_cylinder_frustum(lpt(0.0, +0.0030, 0.0), lpt(0.0, -0.0042, 0.0), 0.0036, 0.0033, segs=20)
    mb.add_sphere(lpt(0.0, -0.0040, 0.0), 0.0034, stacks=8, slices=16)

    # Compact angled forged crank arm rising rearward & upward inside clear corridor (|tlat| <= 0.0354)
    p_base = lpt(0.0, -0.0038, 0.0)
    p_top = lpt(-0.0150, -0.0038, +0.0135)
    bar_vec = p_top - p_base
    bar_len = float(np.linalg.norm(bar_vec))
    b_ax = bar_vec / bar_len
    b_perp = np.cross(e_l, b_ax); b_perp /= np.linalg.norm(b_perp)
    mb.add_oriented_box(0.5 * (p_base + p_top), b_ax, e_l, b_perp, (0.5 * bar_len, 0.0016, 0.0024))
    mb.add_cylinder_frustum(lpt(-0.0150, -0.0026, +0.0135), lpt(-0.0150, -0.0112, +0.0135), 0.0022, 0.0020, segs=20)
    mb.add_sphere(lpt(-0.0150, -0.0112, +0.0135), 0.0021, stacks=8, slices=16)

    V, N, F = mb.build()
    verify_builder_normals("Fix_Breech_Cover_Handle", V, N, F)
    tip_rel_lever_nat = lpt(-0.0150, -0.0102, +0.0135)
    return V, N, F, lever_pivot_rel_nat, tip_rel_lever_nat


def build_breech_block(axes0, s_front=S_FRONT_LOAD):
    """Build forward M777 charcoal breech ring with wide counterbore + top hinge ears & smooth sand-tan rear tube."""
    c, d, e_l, e_v = axes0["point"], axes0["dir"], axes0["e_l"], axes0["e_v"]

    def btw(sv, lv, vv):
        return c + sv * d + lv * e_l + vv * e_v

    mb_blk = MeshBuilder()
    # Counterbore for interrupted-thread screw plug (r_in=0.0184) + deeper 155mm chamber ring (r_in=0.0124)
    mb_blk.add_annular_tube(btw(s_front, 0.0, 0.0), btw(s_front + 0.0205, 0.0, 0.0), 0.0184, 0.0252, segs=40)
    mb_blk.add_annular_tube(btw(s_front + 0.0195, 0.0, 0.0), btw(s_front + 0.056, 0.0, 0.0), 0.0124, 0.0248, segs=36)
    mb_blk.add_oriented_box(btw(s_front + 0.028, +0.0212, 0.0), d, e_l, e_v, (0.025, 0.0038, 0.0165))
    mb_blk.add_oriented_box(btw(s_front + 0.028, -0.0212, 0.0), d, e_l, e_v, (0.025, 0.0038, 0.0165))
    mb_blk.add_oriented_box(btw(s_front + 0.028, 0.0, +0.0212), d, e_l, e_v, (0.025, 0.0215, 0.0038))
    mb_blk.add_oriented_box(btw(s_front + 0.028, 0.0, -0.0212), d, e_l, e_v, (0.025, 0.0200, 0.0042))
    # Rear breech face rim flange
    mb_blk.add_annular_tube(btw(s_front - 0.001, 0.0, 0.0), btw(s_front + 0.0045, 0.0, 0.0), 0.0184, 0.0258, segs=40)
    # Top clevis ears & bosses squarely centered on carrier hinge axis (s_front - 0.0035, 0, +0.0278)
    s_h = s_front - 0.0035
    for sgn in (-1.0, +1.0):
        mb_blk.add_oriented_box(btw(s_h + 0.0075, sgn * 0.0104, +0.0260), d, e_l, e_v, (0.0095, 0.0024, 0.0048))
        mb_blk.add_cylinder_frustum(btw(s_h, sgn * 0.0080, +0.0278), btw(s_h, sgn * 0.0128, +0.0278), 0.0048, 0.0048, segs=20)

    mb_tan = MeshBuilder()
    # Smooth sand-tan rear barrel tube bridging forward breech block into m777_barrel_group (s = -0.200)
    mb_tan.add_cylinder_frustum(btw(s_front + 0.054, 0.0, 0.0), btw(-0.195, 0.0, 0.0), 0.0225, 0.0200, segs=32)
    mb_tan.add_cylinder_frustum(btw(s_front + 0.056, 0.0, 0.0), btw(s_front + 0.074, 0.0, 0.0), 0.0246, 0.0238, segs=28)
    mb_tan.add_cylinder_frustum(btw(-0.335, 0.0, 0.0), btw(-0.305, 0.0, 0.0), 0.0235, 0.0235, segs=28)

    blk = mb_blk.build()
    tan = mb_tan.build()
    verify_builder_normals("Fix_Breech_Block_Blk", *blk)
    verify_builder_normals("Fix_Breech_Block_Tan", *tan)
    return blk, tan


def build_slotted_cradle_bed(axes0):
    """Build flat M777 rear cradle slide trough with 5 open oval lightening cutouts (replaces fake screw)."""
    c, d, e_l, e_v = axes0["point"], axes0["dir"], axes0["e_l"], axes0["e_v"]

    def btw(sv, lv, vv):
        return c + sv * d + lv * e_l + vv * e_v

    mb_dark = MeshBuilder()
    mb_tan = MeshBuilder()

    s0, s1 = -0.665, -0.418
    s_mid = 0.5 * (s0 + s1)
    half_len = 0.5 * (s1 - s0)
    v_bed = -0.0350
    hv = 0.0025

    # Continuous left/right longitudinal bed flanges framing the central slots
    for sgn in (-1.0, +1.0):
        mb_dark.add_oriented_box(btw(s_mid, sgn * 0.0212, v_bed), d, e_l, e_v, (half_len, 0.0066, hv))
        # Outer sand-tan cradle slide guide rails
        mb_tan.add_oriented_box(btw(s_mid, sgn * 0.0265, -0.0235), d, e_l, e_v, (half_len - 0.002, 0.0022, 0.0095))

    # Rear & front solid aprons + 4 transverse cross-bridges creating 5 open center slots
    mb_dark.add_oriented_box(btw(-0.6565, 0.0, v_bed), d, e_l, e_v, (0.0085, 0.0148, hv))
    mb_dark.add_oriented_box(btw(-0.4270, 0.0, v_bed), d, e_l, e_v, (0.0090, 0.0148, hv))

    # Slot centers across [-0.648, -0.436] (span = 0.212): 5 slots of 0.0295 + 4 bars of 0.0161
    slot_len = 0.0295
    bar_len = 0.0161
    cursor = -0.648
    diag_axes = [
        (d + e_l) / math.sqrt(2.0),
        (d - e_l) / math.sqrt(2.0),
    ]
    for k in range(5):
        s_a = cursor
        s_b = cursor + slot_len
        # Corner chamfers inside each slot so slots look oval rather than sharp rectangles
        for sa_c in (s_a + 0.0022, s_b - 0.0022):
            for l_c in (-0.0124, +0.0124):
                mb_dark.add_oriented_box(btw(sa_c, l_c, v_bed), diag_axes[0], diag_axes[1], e_v, (0.0030, 0.0030, hv))
        cursor = s_b
        if k < 4:
            bar_c = cursor + 0.5 * bar_len
            mb_dark.add_oriented_box(btw(bar_c, 0.0, v_bed), d, e_l, e_v, (0.5 * bar_len, 0.0148, hv))
            cursor += bar_len

    dark = mb_dark.build()
    tan = mb_tan.build()
    verify_builder_normals("Fix_Slotted_Cradle_Bed_Dark", *dark)
    verify_builder_normals("Fix_Slotted_Cradle_Bed_Tan", *tan)
    return dark, tan


def build_right_tube_sleeve(axes0):
    """Smooth cylindrical right recuperator jacket replacing the entire stray coil spring."""
    c, d, e_l, e_v = axes0["point"], axes0["dir"], axes0["e_l"], axes0["e_v"]

    def btw(sv, lv, vv):
        return c + sv * d + lv * e_l + vv * e_v

    mb = MeshBuilder()
    mb.add_cylinder_frustum(btw(-0.584, +0.0718, +0.0180), btw(-0.416, +0.0718, +0.0180), 0.0132, 0.0132, segs=28)
    mb.add_cylinder_frustum(btw(-0.584, +0.0718, +0.0180), btw(-0.576, +0.0718, +0.0180), 0.0146, 0.0146, segs=24)
    mb.add_cylinder_frustum(btw(-0.424, +0.0718, +0.0180), btw(-0.416, +0.0718, +0.0180), 0.0146, 0.0146, segs=24)
    mb.add_sphere(btw(-0.584, +0.0718, +0.0180), 0.0132, stacks=10, slices=24)
    res = mb.build()
    verify_builder_normals("Fix_Right_Tube_Sleeve", *res)
    return res


def build_seal_patches(axes0, cover_pivot_orig, ds_breech=DS_BREECH):
    c, d, e_l, e_v = axes0["point"], axes0["dir"], axes0["e_l"], axes0["e_v"]

    def btw(sv, lv, vv):
        return c + sv * d + lv * e_l + vv * e_v

    mb_ch = MeshBuilder()
    mb_ch.add_annular_tube(btw(-0.6060 + ds_breech, 0.0, 0.0), btw(-0.580 + ds_breech, 0.0, 0.0), 0.0124, 0.0250, segs=36)
    mb_ch.add_cylinder_frustum(btw(-0.581 + ds_breech, 0.0, 0.0), btw(-0.575 + ds_breech, 0.0, 0.0), 0.0244, 0.0244, segs=28)

    mb_fl = MeshBuilder()
    # Preserve twin rear cylinder caps while leaving central slotted cradle cutouts open underneath
    mb_fl.add_cylinder_frustum(btw(-0.663, +0.0345, +0.0028), btw(-0.600, +0.0345, +0.0028), 0.0144, 0.0144, segs=32)
    mb_fl.add_sphere(btw(-0.663, +0.0345, +0.0028), 0.0144, stacks=10, slices=24)
    mb_fl.add_cylinder_frustum(btw(-0.663, +0.0365, -0.0235), btw(-0.610, +0.0365, -0.0235), 0.0144, 0.0144, segs=32)
    mb_fl.add_sphere(btw(-0.663, +0.0365, -0.0235), 0.0144, stacks=10, slices=24)

    mb_cp = MeshBuilder()
    piv = np.asarray(cover_pivot_orig, dtype=np.float64)
    mb_cp.add_cylinder_frustum(btw(-0.662, 0.0, +0.004) - piv, btw(-0.628, 0.0, +0.004) - piv, 0.0135, 0.0135, segs=24)

    ch = mb_ch.build()
    fl = mb_fl.build()
    cp = mb_cp.build()
    verify_builder_normals("Fix_Chamber_Liner", *ch)
    verify_builder_normals("Fix_Cradle_Bottom_Seal", *fl)
    verify_builder_normals("Fix_Breech_Cover_Plug", *cp)
    return ch, fl, cp


def build_cad_tray_assembly(axes0, ds_breech=DS_BREECH):
    c, d, e_l, e_v = axes0["point"], axes0["dir"], axes0["e_l"], axes0["e_v"]

    def btw(sv, lv, vv):
        return c + sv * d + lv * e_l + vv * e_v

    p_load = btw(S_MID_LOAD, 0.0, -0.0108)
    p_stow = btw(-0.6000, +0.0480, +0.0500)

    ds_rear, ds_front = -0.0240, +0.0200
    ds_mid = 0.5 * (ds_rear + ds_front)
    lug_loc = ds_mid * d + 0.0152 * e_l + 0.0064 * e_v
    B_load = p_load + lug_loc
    B_stow = p_stow + lug_loc

    la_a, ve_a = 0.0640, 0.0250
    dB = B_stow - B_load
    midB = 0.5 * (B_stow + B_load)
    s_a = float(np.dot(midB - btw(0.0, la_a, ve_a), dB)) / float(np.dot(d, dB))
    A_mid = btw(s_a, la_a, ve_a)
    A_rear = A_mid + (ds_rear - ds_mid) * d
    A_front = A_mid + (ds_front - ds_mid) * d

    v_load = B_load - A_mid
    v_stow = B_stow - A_mid
    R_arm = float(np.linalg.norm(v_load))
    ax = np.cross(v_load, v_stow)
    ax /= np.linalg.norm(ax)
    ang_tot = math.acos(float(np.clip(np.dot(v_load, v_stow) / (R_arm * R_arm), -1.0, 1.0)))
    R_stow = rot_axis_angle_mat(ax, ang_tot)
    q_arm_stow = mat3_to_quat_xyzw(R_stow)

    u_inplane = np.cross(ax, v_load)
    u_inplane /= np.linalg.norm(u_inplane)
    k_pt = 0.83 * v_load + 0.0200 * u_inplane + 0.0115 * ax
    Q_pre = 0.80 * k_pt
    Q_post = k_pt + 0.42 * (v_load - k_pt)
    Q_bend = 0.25 * Q_pre + 0.50 * k_pt + 0.25 * Q_post
    bezier_pts = [((1.0 - tb) ** 2) * Q_pre + 2.0 * (1.0 - tb) * tb * k_pt + (tb ** 2) * Q_post for tb in np.linspace(0.0, 1.0, 11)]
    arm_centerline = [np.zeros(3, dtype=np.float64)] + bezier_pts + [v_load]

    s_front_arm = s_a + (ds_front - ds_mid)
    P_cyl = btw(s_front_arm, +0.0620, +0.0500)
    ear_loc = Q_bend + 0.0090 * u_inplane
    P_ear_stow = A_front + R_stow @ ear_loc
    u_hyd0 = (P_ear_stow - P_cyl) / float(np.linalg.norm(P_ear_stow - P_cyl))

    u_hose_up = e_v - np.dot(e_v, u_hyd0) * u_hyd0
    u_hose_up /= np.linalg.norm(u_hose_up)
    u_hose_lat = np.cross(u_hyd0, u_hose_up)
    u_hose_lat /= np.linalg.norm(u_hose_lat)
    if np.dot(u_hose_lat, e_l) < 0.0:
        u_hose_lat = -u_hose_lat

    hose1_pts = _cubic_bezier_pts(
        0.0385 * u_hyd0 + 0.0058 * u_hose_up + 0.0012 * u_hose_lat,
        0.0340 * u_hyd0 + 0.0245 * u_hose_up + 0.0038 * u_hose_lat,
        0.0100 * u_hyd0 + 0.0255 * u_hose_up + 0.0046 * u_hose_lat,
        0.0055 * u_hyd0 + 0.0060 * u_hose_up + 0.0020 * u_hose_lat,
        n=17,
    )
    hose2_pts = _cubic_bezier_pts(
        0.0110 * u_hyd0 + 0.0058 * u_hose_up - 0.0012 * u_hose_lat,
        0.0145 * u_hyd0 + 0.0195 * u_hose_up - 0.0022 * u_hose_lat,
        0.0045 * u_hyd0 + 0.0200 * u_hose_up + 0.0008 * u_hose_lat,
        0.0055 * u_hyd0 + 0.0058 * u_hose_up - 0.0018 * u_hose_lat,
        n=15,
    )

    # 1. Fix_Loading_Tray (steel U-trough + curved tan fingers + dark left clamp + rear buffer)
    angs = np.linspace(-1.25, 1.25, 9)
    outer_pts = [(0.0140 * math.sin(a), 0.0128 * (1.0 - math.cos(a)) - 0.0014) for a in angs]
    inner_pts = [(0.0126 * math.sin(a), 0.0128 * (1.0 - math.cos(a))) for a in reversed(angs)]
    tray_poly = outer_pts + inner_pts

    mb_tray_steel = MeshBuilder()
    mb_tray_steel.add_extruded_profile([(-HALF_LEN, tray_poly), (+HALF_LEN, tray_poly)], d, e_l, e_v)
    for bs_bolt in (-0.0210, -0.0150, -0.0090):
        _add_hex_bolt(mb_tray_steel, bs_bolt * d - 0.0170 * e_l + 0.0058 * e_v, -e_l, 0.0010, 0.0008)

    mb_tray_tan = MeshBuilder()
    strap_angs = np.linspace(-1.22, 1.22, 11)
    strap_outer = [(0.0150 * math.sin(a), 0.0133 * (1.0 - math.cos(a)) - 0.0024) for a in strap_angs]
    strap_inner = [(0.01405 * math.sin(a), 0.0128 * (1.0 - math.cos(a)) - 0.00145) for a in reversed(strap_angs)]
    strap_poly = strap_outer + strap_inner

    for dl in (ds_rear, ds_front):
        mb_tray_tan.add_extruded_profile([(dl - 0.0036, strap_poly), (dl + 0.0036, strap_poly)], d, e_l, e_v)
    mb_tray_tan.add_oriented_box(ds_mid * d - 0.0020 * e_v, d, e_l, e_v, (0.0260, 0.0024, 0.0007))
    mb_tray_tan.add_oriented_box((-0.0150) * d - 0.0140 * e_l + 0.0058 * e_v, d, e_l, e_v, (0.0120, 0.0007, 0.0032))
    mb_tray_tan.add_oriented_box((-0.0325) * d + 0.0138 * e_l + 0.0068 * e_v, d, e_l, e_v, (0.0022, 0.0012, 0.0016))

    mb_tray_blk = MeshBuilder()
    bump_c = (-0.0150) * d + (-0.0152) * e_l + (+0.0058) * e_v
    mb_tray_blk.add_oriented_box(bump_c, d, e_l, e_v, (0.0110, 0.0015, 0.0036))

    for dl in (ds_rear, ds_front):
        lc = dl * d + 0.0152 * e_l + 0.0064 * e_v
        strap_edge = dl * d + 0.0138 * e_l + 0.0042 * e_v
        g_vec = lc - strap_edge
        g_ax_s = g_vec / float(np.linalg.norm(g_vec))
        g_ax_l = np.cross(d, g_ax_s)
        g_ax_l /= np.linalg.norm(g_ax_l)
        mb_tray_tan.add_oriented_box(0.5 * (strap_edge + lc), d, g_ax_s, g_ax_l, (0.0034, 0.0026, 0.0014))
        mb_tray_tan.add_oriented_box(dl * d + 0.0140 * e_l + 0.0060 * e_v, d, e_l, e_v, (0.0034, 0.0010, 0.0022))
        for sgn in (-1.0, +1.0):
            ear_c = lc + (sgn * 0.0028) * ax
            mb_tray_tan.add_cylinder_frustum(ear_c - 0.00055 * ax, ear_c + 0.00055 * ax, 0.0028, 0.0028, segs=18)
        mb_tray_blk.add_cylinder_frustum(lc - 0.0034 * ax, lc + 0.0034 * ax, 0.0015, 0.0015, segs=16)

    # Rear buffer merged directly into Fix_Loading_Tray so it hugs the trough bottom cleanly
    p_collar_top = (-0.0320) * d + 0.0125 * e_l + 0.0010 * e_v
    p_collar_bot = (-0.0320) * d + 0.0110 * e_l - 0.0032 * e_v
    mb_tray_tan.add_cylinder_frustum(p_collar_top, p_collar_bot, 0.0018, 0.0020, segs=18)
    mb_tray_tan.add_cylinder_frustum(p_collar_bot + 0.0010 * e_l, p_collar_bot - 0.0006 * e_l, 0.0024, 0.0024, segs=18)
    mb_tray_blk.add_cylinder_frustum((-0.0320) * d + 0.0110 * e_l - 0.0032 * e_v, (-0.0320) * d - 0.0015 * e_l - 0.0032 * e_v, 0.0018, 0.0034, segs=24)

    # 2. Fix_Tray_Upper_Mount
    mb_mount_tan = MeshBuilder()
    mb_mount_blk = MeshBuilder()
    mb_mount_tan.add_oriented_box(btw(s_a, +0.0695, +0.0265), d, e_l, e_v, (0.0310, 0.0045, 0.0095))
    mb_mount_tan.add_oriented_box(btw(s_a, +0.0705, +0.0360), d, e_l, e_v, (0.0250, 0.0038, 0.0025))
    mb_mount_tan.add_oriented_box(btw(s_a, +0.0705, +0.0175), d, e_l, e_v, (0.0260, 0.0038, 0.0025))
    mb_mount_tan.add_oriented_box(btw(s_a - 0.0215, +0.0730, +0.0265), d, e_l, e_v, (0.0100, 0.0034, 0.0120))
    mb_mount_tan.add_oriented_box(btw(s_a + 0.0150, +0.0730, +0.0265), d, e_l, e_v, (0.0110, 0.0034, 0.0120))
    for bs, bv in [(s_a - 0.0270, +0.0330), (s_a - 0.0270, +0.0200), (s_a + 0.0190, +0.0330), (s_a + 0.0190, +0.0200)]:
        _add_hex_bolt(mb_mount_blk, btw(bs, +0.0768, bv), e_l, 0.0018, 0.0012)

    for Aw in (A_rear, A_front):
        for sgn in (-1.0, +1.0):
            yc = Aw + (sgn * 0.0048) * ax
            mb_mount_tan.add_cylinder_frustum(yc - 0.0011 * ax, yc + 0.0011 * ax, 0.0056, 0.0056, segs=24)
            mb_mount_tan.add_oriented_box(yc + 0.0038 * e_l, d, e_l, e_v, (0.0042, 0.0042, 0.0040))
        mb_mount_blk.add_cylinder_frustum(Aw - 0.0068 * ax, Aw + 0.0068 * ax, 0.0025, 0.0025, segs=18)
        for sgn in (-1.0, +1.0):
            wc = Aw + (sgn * 0.0062) * ax
            mb_mount_blk.add_cylinder_frustum(wc - 0.0004 * ax, wc + 0.0004 * ax, 0.0042, 0.0042, segs=18)
            _add_hex_bolt(mb_mount_blk, Aw + (sgn * 0.0072) * ax, ax, 0.0038, 0.0014)

    man_c = btw(s_a + 0.0030, +0.0690, +0.0390)
    mb_mount_tan.add_oriented_box(man_c, d, e_l, e_v, (0.0120, 0.0045, 0.0055))
    for ds_v in (-0.0055, +0.0055):
        mb_mount_blk.add_cylinder_frustum(man_c + ds_v * d + 0.0045 * e_v, man_c + ds_v * d + 0.0080 * e_v, 0.0024, 0.0020, segs=14)
    for ds_b in (-0.0085, +0.0085):
        for dv_b in (-0.0032, +0.0032):
            _add_hex_bolt(mb_mount_blk, man_c + ds_b * d + 0.0048 * e_l + dv_b * e_v, e_l, 0.0014, 0.0010)
    lev_root = man_c - 0.0090 * d + 0.0035 * e_l + 0.0010 * e_v
    lev_mid = lev_root - 0.0110 * d + 0.0085 * e_l + 0.0040 * e_v
    lev_tip = lev_mid - 0.0060 * d + 0.0045 * e_l + 0.0030 * e_v
    mb_mount_tan.add_cylinder_frustum(lev_root, lev_mid, 0.0016, 0.0015, segs=14)
    mb_mount_blk.add_cylinder_frustum(lev_mid, lev_tip, 0.0024, 0.0026, segs=16)

    ped_base = btw(s_front_arm, +0.0660, +0.0300)
    ped_top = btw(s_front_arm, +0.0620, +0.0455)
    mb_mount_tan.add_cylinder_frustum(ped_base, ped_top, 0.0062, 0.0048, segs=20)
    mb_mount_tan.add_oriented_box(btw(s_front_arm, +0.0650, +0.0385), d, e_l, e_v, (0.0052, 0.0042, 0.0085))
    for side in (-1.0, +1.0):
        c_ear = P_cyl + (side * 0.0044) * e_l
        mb_mount_tan.add_cylinder_frustum(c_ear - 0.0009 * e_l, c_ear + 0.0009 * e_l, 0.0044, 0.0044, segs=20)
        mb_mount_tan.add_oriented_box(0.5 * (c_ear + (ped_top + (side * 0.0044) * e_l)), d, e_l, e_v, (0.0038, 0.0009, 0.0038))
    mb_mount_blk.add_cylinder_frustum(P_cyl - 0.0060 * e_l, P_cyl + 0.0060 * e_l, 0.0020, 0.0020, segs=16)
    _add_hex_bolt(mb_mount_blk, P_cyl - 0.0060 * e_l, e_l, 0.0030, 0.0012)
    _add_hex_bolt(mb_mount_blk, P_cyl + 0.0060 * e_l, e_l, 0.0030, 0.0012)

    jumper_pts = _cubic_bezier_pts(
        man_c + 0.0090 * d + 0.0025 * e_v,
        btw(s_front_arm - 0.0110, +0.0725, +0.0480),
        btw(s_front_arm - 0.0030, +0.0700, +0.0505),
        ped_top + 0.0030 * e_l + 0.0010 * e_v,
        n=11,
    )
    _add_tube_curve(mb_mount_blk, jumper_pts, 0.0013, segs=10)

    # 3. Fix_Tray_Arm_Rear & Fix_Tray_Arm_Front
    P0, P1, P2 = np.zeros(3, dtype=np.float64), Q_bend, v_load

    def add_swept_chamfer_arm(mb_t, pts_cl):
        n_cl = len(pts_cl)
        rings, tangents = [], []
        cum_s = [0.0]
        for i in range(1, n_cl):
            cum_s.append(cum_s[-1] + float(np.linalg.norm(pts_cl[i] - pts_cl[i - 1])))
        tot_s = cum_s[-1]
        for i in range(n_cl):
            if i == 0:
                ti = pts_cl[1] - pts_cl[0]
            elif i == n_cl - 1:
                ti = pts_cl[-1] - pts_cl[-2]
            else:
                ti = (pts_cl[i + 1] - pts_cl[i]) / float(np.linalg.norm(pts_cl[i + 1] - pts_cl[i])) + (
                    pts_cl[i] - pts_cl[i - 1]
                ) / float(np.linalg.norm(pts_cl[i] - pts_cl[i - 1]))
            ti /= float(np.linalg.norm(ti))
            ax_u = ax - np.dot(ax, ti) * ti
            ax_u /= float(np.linalg.norm(ax_u))
            ax_v = np.cross(ti, ax_u)
            ax_v /= float(np.linalg.norm(ax_v))
            frac = cum_s[i] / tot_s
            s_taper = max(0.0, min(1.0, (frac - 0.55) / 0.45))
            hi = 0.0028 - 0.0002 * s_taper
            hw = 0.0039 - 0.0003 * s_taper
            cu, cv = 0.72 * hi, 0.72 * hw
            prof = [(+hi, +cv), (+cu, +hw), (-cu, +hw), (-hi, +cv), (-hi, -cv), (-cu, -hw), (+cu, -hw), (+hi, -cv)]
            rings.append([pts_cl[i] + u * ax_u + v * ax_v for (u, v) in prof])
            tangents.append(ti)
        M = len(rings[0])
        for i in range(n_cl - 1):
            for j in range(M):
                jn = (j + 1) % M
                A, B, C, D = rings[i][j], rings[i][jn], rings[i + 1][jn], rings[i + 1][j]
                n = np.cross(B - A, D - A)
                nl = float(np.linalg.norm(n))
                if nl < 1e-11:
                    continue
                n /= nl
                mb_t._add_part(np.array([A, B, C, D], dtype=np.float64), np.tile(n[None, :], (4, 1)), np.array([[0, 1, 2], [0, 2, 3]], dtype=np.uint32))
        for idx_cap, sgn_n in [(0, -1.0), (n_cl - 1, +1.0)]:
            ring_c = np.array(rings[idx_cap], dtype=np.float64)
            cent_c = pts_cl[idx_cap]
            n_cap = sgn_n * tangents[idx_cap]
            verts_c = np.vstack([cent_c[None, :], ring_c])
            norms_c = np.tile(n_cap[None, :], (M + 1, 1))
            tris_c = [[0, 1 + ((j + 1) % M), 1 + j] for j in range(M)] if sgn_n < 0 else [[0, 1 + j, 1 + ((j + 1) % M)] for j in range(M)]
            mb_t._add_part(verts_c, norms_c, np.array(tris_c, dtype=np.uint32))

    arms = []
    for nm, Aw, is_front in [("Fix_Tray_Arm_Rear", A_rear, False), ("Fix_Tray_Arm_Front", A_front, True)]:
        mb_arm_tan = MeshBuilder()
        mb_arm_blk = MeshBuilder()
        add_swept_chamfer_arm(mb_arm_tan, arm_centerline)
        mb_arm_tan.add_cylinder_frustum(P0 - 0.0033 * ax, P0 + 0.0033 * ax, 0.0054, 0.0054, segs=24)
        mb_arm_blk.add_cylinder_frustum(P0 - 0.0035 * ax, P0 + 0.0035 * ax, 0.0038, 0.0038, segs=20)
        u01 = (Q_pre - P0) / float(np.linalg.norm(Q_pre - P0))
        mb_arm_tan.add_cylinder_frustum(P0 + 0.0035 * u01, P0 + 0.0110 * u01, 0.0046, 0.0036, segs=18)
        mb_arm_tan.add_cylinder_frustum(P2 - 0.0020 * ax, P2 + 0.0020 * ax, 0.0029, 0.0029, segs=20)
        if is_front:
            mb_arm_tan.add_cylinder_frustum(P1, ear_loc - 0.0015 * u_inplane, 0.0028, 0.0024, segs=16)
            for sgn in (-1.0, +1.0):
                ef = ear_loc + (sgn * 0.0032) * ax
                mb_arm_tan.add_cylinder_frustum(P1 + (sgn * 0.0026) * ax, ef, 0.0021, 0.0019, segs=16)
                mb_arm_tan.add_cylinder_frustum(ef - 0.0008 * ax, ef + 0.0008 * ax, 0.0036, 0.0036, segs=20)
            mb_arm_blk.add_cylinder_frustum(ear_loc - 0.0048 * ax, ear_loc + 0.0048 * ax, 0.0018, 0.0018, segs=16)
            _add_hex_bolt(mb_arm_blk, ear_loc - 0.0048 * ax, ax, 0.0026, 0.0012)
            _add_hex_bolt(mb_arm_blk, ear_loc + 0.0048 * ax, ax, 0.0026, 0.0012)
        m_arm_tan, m_arm_blk = mb_arm_tan.build(), mb_arm_blk.build()
        verify_builder_normals(nm + "_Tan", *m_arm_tan)
        verify_builder_normals(nm + "_Blk", *m_arm_blk)
        arms.append((nm, Aw, m_arm_tan, m_arm_blk))

    # 4. Fix_Tray_Hydraulic_Cyl & Fix_Tray_Hydraulic_Rod (built at u=1 STOWED orientation)
    mb_hcyl_blk = MeshBuilder()
    mb_hcyl_blk.add_cylinder_frustum(0.0030 * u_hyd0, 0.0460 * u_hyd0, 0.0046, 0.0046, segs=28)
    mb_hcyl_blk.add_cylinder_frustum(0.0025 * u_hyd0, 0.0075 * u_hyd0, 0.0053, 0.0053, segs=24)
    mb_hcyl_blk.add_cylinder_frustum(0.0468 * u_hyd0, 0.0482 * u_hyd0, 0.0038, 0.0038, segs=22)
    for sp, sgn_l in [(0.0385, +1.0), (0.0110, -1.0)]:
        p_port = sp * u_hyd0 + 0.0044 * u_hose_up + (sgn_l * 0.0012) * u_hose_lat
        mb_hcyl_blk.add_cylinder_frustum(p_port - 0.0010 * u_hose_up, p_port + 0.0022 * u_hose_up, 0.0022, 0.0020, segs=12)
        _add_hex_bolt(mb_hcyl_blk, p_port + 0.0024 * u_hose_up, u_hose_up, 0.0022, 0.0010)
    for sgn_l in (+1.0, -1.0):
        pc_cl = 0.0055 * u_hyd0 + 0.0050 * u_hose_up + (sgn_l * 0.0019) * u_hose_lat
        mb_hcyl_blk.add_cylinder_frustum(pc_cl - 0.0012 * u_hose_up, pc_cl + 0.0015 * u_hose_up, 0.0019, 0.0019, segs=12)
    _add_tube_curve(mb_hcyl_blk, hose1_pts, 0.0013, segs=12)
    _add_tube_curve(mb_hcyl_blk, hose2_pts, 0.0013, segs=12)

    mb_hcyl_tan = MeshBuilder()
    mb_hcyl_tan.add_cylinder_frustum(-0.0032 * e_l, +0.0032 * e_l, 0.0038, 0.0038, segs=20)
    mb_hcyl_tan.add_cylinder_frustum(0.0410 * u_hyd0, 0.0470 * u_hyd0, 0.0055, 0.0055, segs=28)

    mb_hrod_chrome = MeshBuilder()
    mb_hrod_chrome.add_cylinder_frustum(-0.0048 * u_hyd0, -0.0460 * u_hyd0, 0.0028, 0.0028, segs=24)
    mb_hrod_blk = MeshBuilder()
    _add_hex_bolt(mb_hrod_blk, -0.0045 * u_hyd0, u_hyd0, 0.0036, 0.0026)
    mb_hrod_blk.add_cylinder_frustum(-0.0021 * ax, +0.0021 * ax, 0.0036, 0.0036, segs=20)

    tray_steel, tray_tan, tray_blk = mb_tray_steel.build(), mb_tray_tan.build(), mb_tray_blk.build()
    mount_tan, mount_blk = mb_mount_tan.build(), mb_mount_blk.build()
    hcyl_blk, hcyl_tan = mb_hcyl_blk.build(), mb_hcyl_tan.build()
    hrod_chrome, hrod_blk = mb_hrod_chrome.build(), mb_hrod_blk.build()
    for n_chk, m_chk in [
        ("Tray_Steel", tray_steel), ("Tray_Tan", tray_tan), ("Tray_Blk", tray_blk),
        ("Mount_Tan", mount_tan), ("Mount_Blk", mount_blk),
        ("Hcyl_Blk", hcyl_blk), ("Hcyl_Tan", hcyl_tan),
        ("Hrod_Chrome", hrod_chrome), ("Hrod_Blk", hrod_blk),
    ]:
        verify_builder_normals(n_chk, *m_chk)

    return {
        "p_load": p_load,
        "p_stow": p_stow,
        "A_mid": A_mid,
        "A_front": A_front,
        "A_rear": A_rear,
        "v_load": v_load,
        "lug_loc": lug_loc,
        "ax": ax,
        "ang_tot": ang_tot,
        "q_arm_stow": q_arm_stow,
        "R_stow": R_stow,
        "P_cyl": P_cyl,
        "ear_loc": ear_loc,
        "P_ear_stow": P_ear_stow,
        "u_hyd0": u_hyd0,
        "lev_tip": lev_tip,
        "tray_prims": [(tray_steel, 3), (tray_tan, 1), (tray_blk, 2)],
        "mount_prims": [(mount_tan, 1), (mount_blk, 2)],
        "arms": arms,
        "hcyl_prims": [(hcyl_blk, 2), (hcyl_tan, 1)],
        "hrod_prims": [(hrod_chrome, 4), (hrod_blk, 2)],
    }


def make_prim_collector():
    return {"pos": [], "norm": [], "uv": [], "idx": []}


def append_mesh(col, p_arr, n_arr, u_arr, i_arr):
    base = len(col["pos"])
    col["pos"].extend(p_arr)
    col["norm"].extend(n_arr)
    col["uv"].extend(u_arr)
    for a, b, c in i_arr:
        col["idx"].extend([base + a, base + b, base + c])


def add_cyl(col, cx, cy, cz, axis, r0, r1, length, segs=18):
    hl = length * 0.5
    p_l, n_l, u_l, i_l = [], [], [], []

    def pt(a, r, h):
        ca, sa = math.cos(a), math.sin(a)
        if axis == "y":
            return (cx + ca * r, cy + h, cz + sa * r), (ca, 0.0, sa)
        if axis == "x":
            return (cx + h, cy + ca * r, cz + sa * r), (0.0, ca, sa)
        return (cx + ca * r, cy + sa * r, cz + h), (ca, sa, 0.0)

    for k in range(segs + 1):
        a = (k / segs) * math.pi * 2.0
        p0, nn = pt(a, r0, -hl)
        p1, _ = pt(a, r1, hl)
        p_l.extend([p0, p1])
        n_l.extend([nn, nn])
        u_l.extend([(k / segs, 0.0), (k / segs, 1.0)])
    for k in range(segs):
        b = k * 2
        i_l.extend([(b, b + 2, b + 1), (b + 1, b + 2, b + 3)] if axis == "y" else [(b, b + 1, b + 2), (b + 1, b + 3, b + 2)])
    for h, r, sign in [(-hl, r0, -1.0), (hl, r1, 1.0)]:
        c_pos = (cx, cy + h, cz) if axis == "y" else ((cx + h, cy, cz) if axis == "x" else (cx, cy, cz + h))
        c_norm = (0.0, sign, 0.0) if axis == "y" else ((sign, 0.0, 0.0) if axis == "x" else (0.0, 0.0, sign))
        center_v = len(p_l)
        p_l.append(c_pos); n_l.append(c_norm); u_l.append((0.5, 0.5))
        ring_start = len(p_l)
        for k in range(segs + 1):
            a = (k / segs) * math.pi * 2.0
            pv, _ = pt(a, r, h)
            p_l.append(pv); n_l.append(c_norm); u_l.append((0.5 + 0.5 * math.cos(a), 0.5 + 0.5 * math.sin(a)))
        for k in range(segs):
            flip = (sign > 0) ^ (axis == "y")
            i_l.append((center_v, ring_start + k, ring_start + k + 1) if flip else (center_v, ring_start + k + 1, ring_start + k))
    append_mesh(col, p_l, n_l, u_l, i_l)


def add_extruded_strip(col, pts_xz, inner_xz, y0, y1):
    n = len(pts_xz)
    p_l, n_l, u_l, i_l = [], [], [], []

    def push_quad(a, b, c, d):
        ux, uy, uz = b[0] - a[0], b[1] - a[1], b[2] - a[2]
        vx, vy, vz = c[0] - a[0], c[1] - a[1], c[2] - a[2]
        nx, ny, nz = uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx
        nl = math.sqrt(nx * nx + ny * ny + nz * nz)
        if nl < 1e-9:
            return
        nn = (nx / nl, ny / nl, nz / nl)
        base = len(p_l)
        p_l.extend([a, b, c, d])
        n_l.extend([nn, nn, nn, nn])
        u_l.extend([(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)])
        i_l.extend([(base, base + 1, base + 2), (base, base + 2, base + 3)])

    for k in range(n - 1):
        ox0, oz0 = pts_xz[k]
        ox1, oz1 = pts_xz[k + 1]
        ix0, iz0 = inner_xz[k]
        ix1, iz1 = inner_xz[k + 1]
        push_quad((ix0, y1, iz0), (ox0, y1, oz0), (ox1, y1, oz1), (ix1, y1, iz1))
        push_quad((ox0, y0, oz0), (ix0, y0, iz0), (ix1, y0, iz1), (ox1, y0, oz1))
        push_quad((ox0, y0, oz0), (ox1, y0, oz1), (ox1, y1, oz1), (ox0, y1, oz0))
        push_quad((ix1, y0, iz1), (ix0, y0, iz0), (ix0, y1, iz0), (ix1, y1, iz1))
    push_quad((inner_xz[0][0], y0, inner_xz[0][1]), (pts_xz[0][0], y0, pts_xz[0][1]), (pts_xz[0][0], y1, pts_xz[0][1]), (inner_xz[0][0], y1, inner_xz[0][1]))
    push_quad((pts_xz[-1][0], y0, pts_xz[-1][1]), (inner_xz[-1][0], y0, inner_xz[-1][1]), (inner_xz[-1][0], y1, inner_xz[-1][1]), (pts_xz[-1][0], y1, pts_xz[-1][1]))
    append_mesh(col, p_l, n_l, u_l, i_l)


def add_continuous_curved_rack(col, pitch_r, n_ring, center_ang, half_teeth, y_center, height):
    d_theta = (math.pi * 2.0) / n_ring
    mod = (2.0 * pitch_r) / n_ring
    r_root = pitch_r - 1.10 * mod
    r_tip = pitch_r + 0.90 * mod
    r_inner = pitch_r - 0.110
    pts_outer, pts_inner = [], []
    for i in range(-half_teeth, half_teeth):
        a0 = center_ang + i * d_theta
        for frac, rad in [(0.00, r_root), (0.18, r_root), (0.32, r_tip), (0.68, r_tip), (0.82, r_root)]:
            ang = a0 + frac * d_theta
            pts_outer.append((math.sin(ang) * rad, -math.cos(ang) * rad))
            pts_inner.append((math.sin(ang) * r_inner, -math.cos(ang) * r_inner))
    a_end = center_ang + half_teeth * d_theta
    pts_outer.append((math.sin(a_end) * r_root, -math.cos(a_end) * r_root))
    pts_inner.append((math.sin(a_end) * r_inner, -math.cos(a_end) * r_inner))
    add_extruded_strip(col, pts_outer, pts_inner, y_center - height * 0.5, y_center + height * 0.5)


def add_continuous_spur_pinion(col, pitch_r, n_teeth, height, phase_rad=0.0):
    mod = (2.0 * pitch_r) / n_teeth
    r_root = pitch_r - 1.10 * mod
    r_tip = pitch_r + 0.90 * mod
    r_inner = pitch_r * 0.55
    d_theta = (math.pi * 2.0) / n_teeth
    pts_outer, pts_inner = [], []
    for k in range(n_teeth):
        a0 = phase_rad + (k - 0.5) * d_theta
        for frac, rad in [(0.00, r_root), (0.18, r_root), (0.32, r_tip), (0.68, r_tip), (0.82, r_root)]:
            ang = a0 + frac * d_theta
            pts_outer.append((math.sin(ang) * rad, -math.cos(ang) * rad))
            pts_inner.append((math.sin(ang) * r_inner, -math.cos(ang) * r_inner))
    pts_outer.append(pts_outer[0])
    pts_inner.append(pts_inner[0])
    add_extruded_strip(col, pts_outer, pts_inner, -height * 0.5, height * 0.5)
    add_cyl(col, 0, 0, 0, "y", r_inner * 1.05, r_inner * 1.05, height * 1.05, 16)
    add_cyl(col, 0, 0.140, 0, "y", 0.068, 0.068, 0.21, 14)


def finalize_col(col):
    return (
        np.array(col["pos"], dtype=np.float32),
        np.array(col["norm"], dtype=np.float32),
        np.array(col["uv"], dtype=np.float32),
        np.array(col["idx"], dtype=np.uint32).reshape(-1, 3),
    )


def main():
    assert os.path.exists(SRC_GLB), f"Missing {SRC_GLB}"
    assert os.path.exists(PART_NPZ), f"Missing {PART_NPZ}"
    orig_gltf, pos, norm, uv, tris, images_raw = read_glb_raw(SRC_GLB)
    npz = np.load(PART_NPZ)
    labs = npz["face_labels"]
    reg = json.loads(str(npz["regions_json"]))["regions"]
    axes_raw = json.loads(str(npz["axes_json"]))
    id_to_name = {v["label_id"]: k for k, v in reg.items()}
    print(f"Loaded untouched M777_1.glb: verts={len(pos):,}, tris={len(tris):,}, labels={len(labs):,}")

    tex_bytes = process_textures_sand_tan(images_raw)
    print("Preserved sand-tan textures (2K albedo, 1K MR/normal):", [len(b) for b in tex_bytes])

    c0 = np.array(axes_raw["bore"]["point"], dtype=np.float64)
    d = np.array(axes_raw["bore"]["dir"], dtype=np.float64)
    e_l = np.array(axes_raw["bore"]["e_l"], dtype=np.float64)
    e_v = np.array(axes_raw["bore"]["e_v"], dtype=np.float64)
    axes0 = {"point": c0, "dir": d, "e_l": e_l, "e_v": e_v}

    world_pos = nat_to_world(pos).astype(np.float32)
    world_pos[:, 1] = np.maximum(0.0, world_pos[:, 1])
    cradle_pos = world_to_cradle(world_pos).astype(np.float32)

    f_cent = pos[tris].mean(1).astype(np.float64)
    f_names = np.array([id_to_name[int(l)] for l in labs])
    rel0 = f_cent - c0
    ts = rel0 @ d
    tlat = rel0 @ e_l
    tvert = rel0 @ e_v
    tr = np.hypot(tlat, tvert)

    # Exact Pass 7 cover + bore + old-tray excision masks
    cover_mask = (f_names == "breech_cover") & (tlat >= -0.0158) & (tlat <= +0.0158) & (tvert >= -0.0120) & (ts <= -0.626)
    carrier_clear = (
        (f_names == "breech")
        & (ts >= -0.680) & (ts <= -0.624)
        & (tlat >= -0.0225) & (tlat <= +0.0280)
        & (tvert >= -0.036) & (tvert <= +0.032)
    )
    lt_id = reg["loading_tray"]["label_id"]
    uc_id = reg["upper_carriage"]["label_id"]
    cr_id = reg["cradle"]["label_id"]
    strip_old_tray = (
        (labs == lt_id)
        | (
            ((labs == cr_id) | (f_names == "breech"))
            & (ts >= -0.660)
            & (ts <= -0.518)
            & (tlat >= +0.0230)
            & (tlat <= +0.0640)
            & (tvert >= +0.0255)
        )
    )
    # Remove fake central ribbed screw/breech stub + entire right coil spring so real slotted cradle + smooth sleeve fit cleanly
    strip_center_fake_screw = (
        ((f_names == "cradle") | (f_names == "breech") | (f_names == "loading_tray"))
        & (ts >= -0.708)
        & (ts <= -0.422)
        & (np.abs(tlat) <= 0.0265)
        & (tvert >= -0.0320)
    )
    strip_right_fake_spring = (
        (f_names == "cradle")
        & (ts >= -0.586)
        & (ts <= -0.416)
        & (tlat >= +0.0550)
        & (tlat <= +0.0880)
        & (tvert >= +0.0020)
        & (tvert <= +0.0340)
    )
    plug_mask = (
        (((f_names == "breech") | (f_names == "cradle")) & (ts >= -0.625) & (ts <= -0.585) & (tr < 0.0130))
        | carrier_clear
        | ((f_names == "breech_cover") & (~cover_mask))
    )
    body_mask_raw = (~cover_mask) & (~strip_old_tray) & (~strip_center_fake_screw) & (~strip_right_fake_spring) & (~plug_mask)
    body_mask_clean = filter_small_welded_mask(pos, tris, body_mask_raw, min_faces=150)
    cover_mask_clean = filter_small_welded_mask(pos, tris, cover_mask, min_faces=150)
    print(f"Pass 7 clean filter: body dropped {int(body_mask_raw.sum() - body_mask_clean.sum())} tris, cover dropped {int(cover_mask.sum() - cover_mask_clean.sum())} tris")

    # Trim scanned rack + occluded outer rim on base_disc so 53.3-deg steel rack meshes cleanly
    fc_w = nat_to_world(f_cent)
    ang_rack_deg = np.degrees(np.arctan2(fc_w[:, 0], -fc_w[:, 2]))
    r_rack_w = np.hypot(fc_w[:, 0], fc_w[:, 2])
    m_rack_sector_trim = (
        (f_names == "base_disc")
        & (r_rack_w > 0.955)
        & (fc_w[:, 1] > 0.155)
        & (fc_w[:, 1] < 0.325)
        & (ang_rack_deg > -2.0)
        & (ang_rack_deg < 62.0)
    )

    m_trails = body_mask_clean & np.isin(f_names, ["front_legs", "rear_trails"])
    m_wheels = body_mask_clean & (f_names == "wheels")
    m_baseplate = body_mask_clean & (f_names == "base_disc") & (~m_rack_sector_trim)
    m_upper = body_mask_clean & np.isin(f_names, ["upper_carriage", "traverse_shaft", "sight_left", "sight_right", "loose_0"])
    m_cradle = body_mask_clean & np.isin(f_names, ["cradle", "breech", "loose_2", "loose_3"])
    m_barrel = body_mask_clean & (f_names == "barrel_group")
    m_trav_wh = body_mask_clean & (f_names == "traverse_handwheel")
    m_elev_wh_r = body_mask_clean & (f_names == "loose_1")

    def mask_world_center(m_faces):
        pts = world_pos[np.unique(tris[m_faces])]
        return 0.5 * (pts.min(axis=0) + pts.max(axis=0))

    trav_wheel_hub_world = mask_world_center(m_trav_wh)
    elev_r_hub_world = mask_world_center(m_elev_wh_r)
    elev_l_hub_world = nat_to_world(ELEV_WHEEL_L_HUB_NAT)
    cover_pivot_orig_cradle = nat_to_cradle(COVER_PIVOT_NAT)
    cover_hinge_nat, screw_ch, screw_gm, screw_st = build_interrupted_screw_breech(axes0, S_FRONT_LOAD)
    cover_pivot_cradle = nat_to_cradle(cover_hinge_nat)

    part_specs = [
        ("m777_trails", m_trails, world_pos, np.zeros(3), "static", 0.044, 0.120, 0.320, 6, 18, 8),
        ("m777_wheels", m_wheels, world_pos, np.zeros(3), "static", 0.036, 0.110, 0.260, 6, 15, 6),
        ("m777_baseplate", m_baseplate, world_pos, np.zeros(3), "static", 0.042, 0.120, 0.320, 6, 18, 8),
        ("m777_upper_carriage", m_upper, world_pos, np.zeros(3), "upper", 0.034, 0.105, 0.260, 6, 14, 6),
        ("m777_cradle", m_cradle, cradle_pos, np.zeros(3), "cradle", 0.038, 0.115, 0.300, 6, 15, 6),
        ("m777_barrel_group", m_barrel, cradle_pos, np.zeros(3), "cradle", 0.035, 0.095, 0.240, 6, 12, 6),
        ("m777_breech_cover", cover_mask_clean, cradle_pos, cover_pivot_orig_cradle, "cradle", 0.012, 0.035, 0.080, 4, 8, 4),
        ("m777_traverse_wheel", m_trav_wh, world_pos, trav_wheel_hub_world, "upper", 0.016, 0.042, 0.080, 4, 8, 4),
        ("m777_elev_wheel_r", m_elev_wh_r, world_pos, elev_r_hub_world, "upper", 0.016, 0.042, 0.080, 4, 8, 4),
    ]

    lod_data = {0: {}, 1: {}, 2: {}}
    lod_totals = {0: 0, 1: 0, 2: 0}
    for name, mask, src_arr, offset, frame, c0_cell, c1_cell, c2_cell, mv0, mv1, mv2 in part_specs:
        part_tris = tris[mask]
        src_p = src_arr - offset.astype(np.float32)
        for tier, cell, mv, sm_iters, uvq in [
            (0, c0_cell, mv0, 2, 64.0),
            (1, c1_cell, mv1, 2, 32.0),
            (2, c2_cell, mv2, 1, 16.0),
        ]:
            dp, du, di = decimate_part_crackfree(src_p, uv, part_tris, cell, uv_quant=uvq)
            dp, du, di = filter_small_islands(dp, du, di, mv)
            dp = smooth_surface_taubin(dp, di, iters=sm_iters, lam=0.33, mu=-0.34)
            if frame == "static":
                dp[:, 1] = np.maximum(0.0, dp[:, 1])
            dp, dn, du, di = recompute_smooth_normals(dp, du, di, crease_deg=42.0)
            lod_data[tier][name] = (dp, dn, du, di)
            lod_totals[tier] += len(di)
        print(
            f"  {name:22s}: raw={mask.sum():7,} -> LOD0={len(lod_data[0][name][3]):5,} "
            f"| LOD1={len(lod_data[1][name][3]):5,} | LOD2={len(lod_data[2][name][3]):4,}"
        )

    # -----------------------------------------------------------------------
    # Build & Transform Pass 7 Procedural Hardware into Meter Node-Local Spaces
    # -----------------------------------------------------------------------
    wh_v, wh_n, wh_f = build_left_elevation_handwheel(ELEV_WHEEL_L_HUB_NAT)
    ha_v, ha_n, ha_f, ha_pivot_rel_nat, ha_tip_rel_nat = build_breech_cover_handle_on_carrier(axes0, cover_hinge_nat)
    (ch_v, ch_n, ch_f), (fl_v, fl_n, fl_f), (cp_v, cp_n, cp_f) = build_seal_patches(axes0, COVER_PIVOT_NAT, DS_BREECH)
    breech_blk, breech_tan = build_breech_block(axes0, S_FRONT_LOAD)
    bed_dark, bed_tan = build_slotted_cradle_bed(axes0)
    right_sleeve = build_right_tube_sleeve(axes0)
    cad = build_cad_tray_assembly(axes0, DS_BREECH)

    p_load_c = nat_to_cradle(cad["p_load"])
    p_stow_c = nat_to_cradle(cad["p_stow"])
    a_mid_c = nat_to_cradle(cad["A_mid"])
    a_front_c = nat_to_cradle(cad["A_front"])
    a_rear_c = nat_to_cradle(cad["A_rear"])
    v_load_c = vec_nat_to_cradle(cad["v_load"], scale=SCALE)
    lug_loc_c = vec_nat_to_cradle(cad["lug_loc"], scale=SCALE)
    ax_c = dir_nat_to_cradle(cad["ax"])
    ang_tot = cad["ang_tot"]
    q_arm_stow_c = mat3_to_quat_xyzw(rot_axis_angle_mat(ax_c, ang_tot)).tolist()
    p_cyl_c = nat_to_cradle(cad["P_cyl"])
    ear_loc_c = vec_nat_to_cradle(cad["ear_loc"], scale=SCALE)
    p_ear_stow_c = nat_to_cradle(cad["P_ear_stow"])
    u_hyd0_c = dir_nat_to_cradle(cad["u_hyd0"])
    lev_tip_c = nat_to_cradle(cad["lev_tip"])
    ha_pivot_c = vec_nat_to_cradle(ha_pivot_rel_nat, scale=SCALE)
    ha_tip_c = vec_nat_to_cradle(ha_tip_rel_nat, scale=SCALE)

    col_rack = make_prim_collector()
    add_continuous_curved_rack(col_rack, RING_PITCH_R, RING_TEETH, PINION_ANGLE_RAD, RACK_HALF_TEETH, GEAR_Y, 0.115)
    col_pinion = make_prim_collector()
    add_continuous_spur_pinion(col_pinion, PINION_PITCH_R, PINION_TEETH, 0.115, phase_rad=PINION_ANGLE_RAD + math.pi)

    multi_meshes = [
        ("Fix_Curved_Rack", [(*finalize_col(col_rack), 3)]),
        ("Fix_Traverse_Pinion", [(*finalize_col(col_pinion), 3)]),
        ("Fix_Breech_Block", [
            (*transform_builder_to_world_or_cradle(*breech_blk, to_cradle=True), 2),
            (*transform_builder_to_world_or_cradle(*breech_tan, to_cradle=True), 1),
        ]),
        ("Fix_Slotted_Cradle_Bed", [
            (*transform_builder_to_world_or_cradle(*bed_dark, to_cradle=True), 2),
            (*transform_builder_to_world_or_cradle(*bed_tan, to_cradle=True), 1),
        ]),
        ("Fix_Right_Tube_Sleeve", [(*transform_builder_to_world_or_cradle(*right_sleeve, to_cradle=True), 1)]),
        ("Fix_Chamber_Liner", [(*transform_builder_to_world_or_cradle(ch_v, ch_n, ch_f, to_cradle=True), 2)]),
        ("Fix_Cradle_Bottom_Seal", [(*transform_builder_to_world_or_cradle(fl_v, fl_n, fl_f, to_cradle=True), 1)]),
        ("Fix_Breech_Cover_Plug", [(*transform_builder_to_world_or_cradle(cp_v, cp_n, cp_f, to_cradle=True, local_zero_centered=True), 2)]),
        ("Fix_Breech_Screw_Block", [
            (*transform_builder_to_world_or_cradle(*screw_ch, to_cradle=True, local_zero_centered=True), 2),
            (*transform_builder_to_world_or_cradle(*screw_gm, to_cradle=True, local_zero_centered=True), 5),
            (*transform_builder_to_world_or_cradle(*screw_st, to_cradle=True, local_zero_centered=True), 3),
        ]),
        ("Fix_Breech_Cover_Handle", [(*transform_builder_to_world_or_cradle(ha_v, ha_n, ha_f, to_cradle=True, local_zero_centered=True), 2)]),
        ("Fix_Left_Elevation_Handwheel", [(*transform_builder_to_world_or_cradle(wh_v, wh_n, wh_f, to_cradle=False, offset_out=elev_l_hub_world), 1)]),
        ("Fix_Loading_Tray", [(*transform_builder_to_world_or_cradle(v, n, f, to_cradle=True, local_zero_centered=True), mat_i) for ((v, n, f), mat_i) in cad["tray_prims"]]),
        ("Fix_Tray_Upper_Mount", [(*transform_builder_to_world_or_cradle(v, n, f, to_cradle=True), mat_i) for ((v, n, f), mat_i) in cad["mount_prims"]]),
        ("Fix_Tray_Arm_Rear", [
            (*transform_builder_to_world_or_cradle(*cad["arms"][0][2], to_cradle=True, local_zero_centered=True), 1),
            (*transform_builder_to_world_or_cradle(*cad["arms"][0][3], to_cradle=True, local_zero_centered=True), 2),
        ]),
        ("Fix_Tray_Arm_Front", [
            (*transform_builder_to_world_or_cradle(*cad["arms"][1][2], to_cradle=True, local_zero_centered=True), 1),
            (*transform_builder_to_world_or_cradle(*cad["arms"][1][3], to_cradle=True, local_zero_centered=True), 2),
        ]),
        ("Fix_Tray_Hydraulic_Cyl", [(*transform_builder_to_world_or_cradle(v, n, f, to_cradle=True, local_zero_centered=True), mat_i) for ((v, n, f), mat_i) in cad["hcyl_prims"]]),
        ("Fix_Tray_Hydraulic_Rod", [(*transform_builder_to_world_or_cradle(v, n, f, to_cradle=True, local_zero_centered=True), mat_i) for ((v, n, f), mat_i) in cad["hrod_prims"]]),
    ]

    proc_tris = sum(len(tri) for _, plist in multi_meshes for (_, _, _, tri, _) in plist)
    print(f"Gun LOD tris (segmented M777_1): LOD0={lod_totals[0]:,}, LOD1={lod_totals[1]:,}, LOD2={lod_totals[2]:,} | proc={proc_tris:,}")

    # -----------------------------------------------------------------------
    # Pack Binary GLB 2.0
    # -----------------------------------------------------------------------
    bin_chunks, buffer_views, accessors, meshes = [], [], [], []

    def pad4():
        rem = sum(len(x) for x in bin_chunks) % 4
        if rem:
            bin_chunks.append(b"\x00" * (4 - rem))

    def push_bv(raw_bytes, target=None):
        pad4()
        off = sum(len(x) for x in bin_chunks)
        bin_chunks.append(raw_bytes)
        bv = {"buffer": 0, "byteOffset": off, "byteLength": len(raw_bytes)}
        if target is not None:
            bv["target"] = target
        buffer_views.append(bv)
        return len(buffer_views) - 1

    def push_acc(arr, acc_type, comp_type, with_minmax=False, target=None):
        bv_idx = push_bv(arr.tobytes(), target=target)
        acc = {"bufferView": bv_idx, "byteOffset": 0, "componentType": comp_type, "count": int(len(arr)), "type": acc_type}
        if with_minmax and len(arr) > 0:
            acc["min"] = arr.min(axis=0).astype(float).tolist()
            acc["max"] = arr.max(axis=0).astype(float).tolist()
        accessors.append(acc)
        return len(accessors) - 1

    gltf_images, gltf_textures = [], []
    for i, jb in enumerate(tex_bytes):
        bv_idx = push_bv(jb)
        gltf_images.append({"bufferView": bv_idx, "mimeType": "image/jpeg", "name": f"m777_sand_tex_{i}"})
        gltf_textures.append({"sampler": 0, "source": i})

    materials = [
        {
            "name": "m777_sand_pbr",
            "pbrMetallicRoughness": {
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                "metallicFactor": 1.0,
                "roughnessFactor": 1.0,
                "baseColorTexture": {"index": 0, "texCoord": 0},
                "metallicRoughnessTexture": {"index": 1, "texCoord": 0},
            },
            "normalTexture": {"index": 2, "scale": 1.0},
            "alphaMode": "OPAQUE",
        },
        {
            "name": "Fix_Sand_Tan",
            "pbrMetallicRoughness": {
                "baseColorFactor": [srgb_to_linear(187), srgb_to_linear(171), srgb_to_linear(142), 1.0],
                "metallicFactor": 0.0,
                "roughnessFactor": 186.0 / 255.0,
            },
        },
        {
            "name": "Fix_Charcoal_Black",
            "pbrMetallicRoughness": {
                "baseColorFactor": [srgb_to_linear(44), srgb_to_linear(40), srgb_to_linear(38), 1.0],
                "metallicFactor": 0.16,
                "roughnessFactor": 0.58,
            },
        },
        {
            "name": "Fix_Tray_Steel",
            "pbrMetallicRoughness": {
                "baseColorFactor": [srgb_to_linear(176), srgb_to_linear(179), srgb_to_linear(173), 1.0],
                "metallicFactor": 0.55,
                "roughnessFactor": 0.36,
            },
        },
        {
            "name": "Fix_Hydraulic_Chrome",
            "pbrMetallicRoughness": {
                "baseColorFactor": [0.85, 0.87, 0.90, 1.0],
                "metallicFactor": 0.88,
                "roughnessFactor": 0.16,
            },
        },
        {
            "name": "Fix_Breech_Gunmetal",
            "pbrMetallicRoughness": {
                "baseColorFactor": [srgb_to_linear(76), srgb_to_linear(79), srgb_to_linear(84), 1.0],
                "metallicFactor": 0.62,
                "roughnessFactor": 0.36,
            },
        },
    ]

    part_mesh_idx = {}
    for tier in (0, 1, 2):
        suffix = "" if tier == 0 else f"_lod{tier}"
        for name, *_ in part_specs:
            dp, dn, du, di = lod_data[tier][name]
            p_acc = push_acc(dp.astype(np.float32), "VEC3", 5126, with_minmax=True, target=34962)
            n_acc = push_acc(dn.astype(np.float32), "VEC3", 5126, with_minmax=False, target=34962)
            u_acc = push_acc(du.astype(np.float32), "VEC2", 5126, with_minmax=False, target=34962)
            i_acc = push_acc(di.reshape(-1).astype(np.uint32), "SCALAR", 5125, with_minmax=False, target=34963)
            mname = f"{name}{suffix}"
            meshes.append({
                "name": mname,
                "primitives": [{"attributes": {"POSITION": p_acc, "NORMAL": n_acc, "TEXCOORD_0": u_acc}, "indices": i_acc, "material": 0, "mode": 4}],
            })
            part_mesh_idx[mname] = len(meshes) - 1

    for mname, plist in multi_meshes:
        prims = []
        for dp, dn, du, di, mat_idx in plist:
            p_acc = push_acc(dp.astype(np.float32), "VEC3", 5126, with_minmax=True, target=34962)
            n_acc = push_acc(dn.astype(np.float32), "VEC3", 5126, with_minmax=False, target=34962)
            u_acc = push_acc(du.astype(np.float32), "VEC2", 5126, with_minmax=False, target=34962)
            i_acc = push_acc(di.reshape(-1).astype(np.uint32), "SCALAR", 5125, with_minmax=False, target=34963)
            prims.append({"attributes": {"POSITION": p_acc, "NORMAL": n_acc, "TEXCOORD_0": u_acc}, "indices": i_acc, "material": mat_idx, "mode": 4})
        meshes.append({"name": mname, "primitives": prims})
        part_mesh_idx[mname] = len(meshes) - 1

    pitch_rest = -math.radians(26.0)
    pitch_q = [math.sin(pitch_rest * 0.5), 0.0, 0.0, math.cos(pitch_rest * 0.5)]

    r5 = lambda v: [round(float(x), 5) for x in v]
    r6 = lambda v: [round(float(x), 6) for x in v]

    m777_meta = {
        "scale": SCALE,
        "czRing": CZ_RING,
        "trunnionPos": r5(TRUNNION_WORLD),
        "nativePitchRad": round(NATIVE_PITCH_RAD, 6),
        "breechMouthCradleZ": round(float(nat_to_cradle(c0 + S_FRONT_LOAD * d)[2]), 5),
        "ringPitchRadiusM": RING_PITCH_R,
        "ringTeeth": RING_TEETH,
        "rackCenterDeg": 30.0,
        "rackHalfTeeth": RACK_HALF_TEETH,
        "pinionPitchRadiusM": PINION_PITCH_R,
        "pinionTeeth": PINION_TEETH,
        "pinionAngleRad": round(PINION_ANGLE_RAD, 6),
        "pinionPos": PINION_POS,
        "gearY": GEAR_Y,
        "travWheelPos": r5(trav_wheel_hub_world),
        "elevWheelPosL": r5(elev_l_hub_world),
        "elevWheelPosR": r5(elev_r_hub_world),
        "coverPivot": r5(cover_pivot_cradle),
        "coverOpenDeg": 128.0,
        "coverHandlePivotLocal": r5(ha_pivot_c),
        "coverHandleTipLocal": r5(ha_tip_c),
        "trayLengthM": round(L_MODEL * SCALE, 4),
        "trayStowPos": r5(p_stow_c),
        "trayLoadPos": r5(p_load_c),
        "trayPivotMid": r5(a_mid_c),
        "trayPivotFront": r5(a_front_c),
        "trayPivotRear": r5(a_rear_c),
        "trayVLoad": r5(v_load_c),
        "trayLugOffset": r5(lug_loc_c),
        "trayHingeAxis": r6(ax_c),
        "traySweepRad": round(float(ang_tot), 6),
        "trayArmStowQuat": [round(float(x), 6) for x in q_arm_stow_c],
        "trayHydCylPivot": r5(p_cyl_c),
        "trayHydEarLocal": r5(ear_loc_c),
        "trayHydEarStow": r5(p_ear_stow_c),
        "trayHydRestDir": r6(u_hyd0_c),
        "trayLeverTipCradle": r5(lev_tip_c),
        "lodTotals": lod_totals,
        "procTris": proc_tris,
    }
    print("m777Meta tray kinematics:", json.dumps({k: m777_meta[k] for k in ["trayLengthM", "trayStowPos", "trayLoadPos", "trayPivotFront", "trayPivotRear", "trayHingeAxis", "traySweepRad", "trayHydCylPivot", "trayHydEarStow", "trayHydRestDir", "coverPivot"]}))

    nodes = [
        {"name": "M777_Root", "children": [1, 2], "extras": {"m777Meta": m777_meta}},
        {"name": "WORLD_STATIC", "children": [3, 4, 5, 6]},
        {"name": "ROTATING_GUN", "children": [7]},
        {"name": "m777_trails", "mesh": part_mesh_idx["m777_trails"]},
        {"name": "m777_wheels", "mesh": part_mesh_idx["m777_wheels"]},
        {"name": "m777_baseplate", "mesh": part_mesh_idx["m777_baseplate"]},
        {"name": "Fix_Curved_Rack", "mesh": part_mesh_idx["Fix_Curved_Rack"]},
        {"name": "m777_upper_carriage", "mesh": part_mesh_idx["m777_upper_carriage"], "children": [8, 9, 10, 11, 12]},
        {"name": "Fix_Traverse_Pinion", "mesh": part_mesh_idx["Fix_Traverse_Pinion"], "translation": PINION_POS},
        {"name": "m777_traverse_wheel", "mesh": part_mesh_idx["m777_traverse_wheel"], "translation": m777_meta["travWheelPos"]},
        {"name": "Fix_Left_Elevation_Handwheel", "mesh": part_mesh_idx["Fix_Left_Elevation_Handwheel"], "translation": m777_meta["elevWheelPosL"]},
        {"name": "m777_elev_wheel_r", "mesh": part_mesh_idx["m777_elev_wheel_r"], "translation": m777_meta["elevWheelPosR"]},
        {"name": "m777_cradle", "mesh": part_mesh_idx["m777_cradle"], "translation": m777_meta["trunnionPos"], "rotation": pitch_q, "children": [13, 14, 15, 16, 17, 19, 20, 21, 22, 23, 24]},
        {"name": "m777_barrel_group", "mesh": part_mesh_idx["m777_barrel_group"]},
        {"name": "Fix_Chamber_Liner", "mesh": part_mesh_idx["Fix_Chamber_Liner"]},
        {"name": "Fix_Cradle_Bottom_Seal", "mesh": part_mesh_idx["Fix_Cradle_Bottom_Seal"]},
        {"name": "m777_breech_cover", "mesh": part_mesh_idx["Fix_Breech_Screw_Block"], "translation": m777_meta["coverPivot"], "children": [18]},
        {"name": "Fix_Loading_Tray", "mesh": part_mesh_idx["Fix_Loading_Tray"], "translation": m777_meta["trayStowPos"]},
        {"name": "Fix_Breech_Cover_Handle", "mesh": part_mesh_idx["Fix_Breech_Cover_Handle"], "translation": m777_meta["coverHandlePivotLocal"]},
        {"name": "Fix_Tray_Upper_Mount", "mesh": part_mesh_idx["Fix_Tray_Upper_Mount"]},
        {"name": "Fix_Tray_Arm_Rear", "mesh": part_mesh_idx["Fix_Tray_Arm_Rear"], "translation": m777_meta["trayPivotRear"], "rotation": m777_meta["trayArmStowQuat"]},
        {"name": "Fix_Tray_Arm_Front", "mesh": part_mesh_idx["Fix_Tray_Arm_Front"], "translation": m777_meta["trayPivotFront"], "rotation": m777_meta["trayArmStowQuat"]},
        {"name": "Fix_Tray_Hydraulic_Cyl", "mesh": part_mesh_idx["Fix_Tray_Hydraulic_Cyl"], "translation": m777_meta["trayHydCylPivot"]},
        {"name": "Fix_Tray_Hydraulic_Rod", "mesh": part_mesh_idx["Fix_Tray_Hydraulic_Rod"], "translation": m777_meta["trayHydEarStow"]},
    ]
    nodes[12]["children"] = [13, 14, 15, 16, 17, 19, 20, 21, 22, 23]

    pad4()
    bin_bytes = b"".join(bin_chunks)
    gltf = {
        "asset": {"version": "2.0", "generator": "process-m777-mesh.py"},
        "scene": 0,
        "scenes": [{"name": "Scene", "nodes": [0]}],
        "nodes": nodes,
        "meshes": meshes,
        "materials": materials,
        "textures": gltf_textures,
        "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}],
        "images": gltf_images,
        "buffers": [{"byteLength": len(bin_bytes)}],
        "bufferViews": buffer_views,
        "accessors": accessors,
    }
    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    if len(json_bytes) % 4:
        json_bytes += b" " * (4 - (len(json_bytes) % 4))
    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_bytes)
    with open(GLB_PATH, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, total_len))
        f.write(struct.pack("<II", len(json_bytes), 0x4E4F534A))
        f.write(json_bytes)
        f.write(struct.pack("<II", len(bin_bytes), 0x004E4942))
        f.write(bin_bytes)
    print(f"Wrote fixed segmented M777.glb: {os.path.getsize(GLB_PATH) / (1024 * 1024):.2f} MB")


if __name__ == "__main__":
    main()
