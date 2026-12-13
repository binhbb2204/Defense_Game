#!/usr/bin/env python3
"""
Creates decimated 3-LOD 34-bone skinned soldier assets from Soldier.glb
into M777_Soldier_LOD.dat (raw binary GLB format with .dat extension so Vite's
import.meta.glob('**/*.glb') never exposes it as a standalone tower).

Features:
  - Preserves exact 34-bone skeleton hierarchy, IBMs, rawBonesMeta, and mocapPoses.
  - Aggregates & renormalizes bone JOINTS_0 / WEIGHTS_0 across clustered vertices.
  - Combines body + back-vest textures into a 2x1 atlas (1 draw call per soldier body)
    and backpack + back-pad into a 2x1 atlas (1 draw call per backpack).
  - Applies volume-preserving Taubin smoothing + 30-deg crease-angle smooth normals.
  - Targets LOD0 ~3,600 tris/soldier, LOD1 ~1,000 tris/soldier, LOD2 ~320 tris/soldier.
"""
import io
import json
import math
import os
import struct
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
SRC_GLB = os.path.join(HERE, "Soldier.glb")
OUT_DAT = os.path.join(HERE, "M777_Soldier_LOD.dat")


def read_soldier_glb(path):
    with open(path, "rb") as f:
        data = f.read()
    jlen = struct.unpack_from("<I", data, 12)[0]
    g = json.loads(data[20 : 20 + jlen].decode("utf-8"))
    bstart = 20 + jlen + 8

    def get_acc(idx):
        acc = g["accessors"][idx]
        bv = g["bufferViews"][acc["bufferView"]]
        off = bstart + bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
        dt = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}[acc["componentType"]]
        nc = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}[acc["type"]]
        arr = np.frombuffer(data, dtype=dt, count=acc["count"] * nc, offset=off).copy()
        return arr.reshape(acc["count"], nc) if nc > 1 else arr

    imgs = []
    for im in g["images"]:
        bv = g["bufferViews"][im["bufferView"]]
        off = bstart + bv.get("byteOffset", 0)
        imgs.append(data[off : off + bv["byteLength"]])

    # Body prim0 + prim1
    p0 = g["meshes"][0]["primitives"][0]
    p1 = g["meshes"][0]["primitives"][1]
    body0 = {
        "pos": get_acc(p0["attributes"]["POSITION"]).astype(np.float32),
        "uv": get_acc(p0["attributes"]["TEXCOORD_0"]).astype(np.float32),
        "joints": get_acc(p0["attributes"]["JOINTS_0"]).astype(np.int32),
        "weights": get_acc(p0["attributes"]["WEIGHTS_0"]).astype(np.float32),
        "tris": get_acc(p0["indices"]).astype(np.uint32).reshape(-1, 3),
    }
    body1 = {
        "pos": get_acc(p1["attributes"]["POSITION"]).astype(np.float32),
        "uv": get_acc(p1["attributes"]["TEXCOORD_0"]).astype(np.float32),
        "joints": get_acc(p1["attributes"]["JOINTS_0"]).astype(np.int32),
        "weights": get_acc(p1["attributes"]["WEIGHTS_0"]).astype(np.float32),
        "tris": get_acc(p1["indices"]).astype(np.uint32).reshape(-1, 3),
    }

    # Backpack prim0 + prim1
    bp0 = g["meshes"][1]["primitives"][0]
    bp1 = g["meshes"][1]["primitives"][1]
    pack0 = {
        "pos": get_acc(bp0["attributes"]["POSITION"]).astype(np.float32),
        "uv": get_acc(bp0["attributes"]["TEXCOORD_0"]).astype(np.float32),
        "tris": get_acc(bp0["indices"]).astype(np.uint32).reshape(-1, 3),
    }
    pack1 = {
        "pos": get_acc(bp1["attributes"]["POSITION"]).astype(np.float32),
        "uv": get_acc(bp1["attributes"]["TEXCOORD_0"]).astype(np.float32),
        "tris": get_acc(bp1["indices"]).astype(np.uint32).reshape(-1, 3),
    }

    ibm = get_acc(g["skins"][0]["inverseBindMatrices"]).astype(np.float32)
    extras0 = g["nodes"][0]["extras"]
    return body0, body1, pack0, pack1, ibm, imgs, extras0


def make_2x1_atlas(img_left_bytes, img_right_bytes_or_rgb, half_w=512, h=512, role_swatches=False):
    im_l = Image.open(io.BytesIO(img_left_bytes)).convert("RGB").resize((half_w, h), Image.Resampling.LANCZOS)
    if isinstance(img_right_bytes_or_rgb, (bytes, bytearray)):
        im_r = Image.open(io.BytesIO(img_right_bytes_or_rgb)).convert("RGB").resize((half_w, h), Image.Resampling.LANCZOS)
    else:
        im_r = Image.new("RGB", (half_w, h), img_right_bytes_or_rgb)
    if role_swatches:
        # Bottom half (v in 0.55..1.0): 6 flat role & hardware swatches for single-draw-call role IDs
        arr_r = np.asarray(im_r, dtype=np.uint8).copy()
        swatches = [
            (0.00, 0.16, (218, 112, 112)),  # chief red
            (0.16, 0.33, (236, 212, 98)),   # gunner yellow
            (0.33, 0.50, (118, 174, 224)),  # loader blue
            (0.50, 0.66, (218, 200, 154)),  # charge tan
            (0.66, 0.83, (232, 165, 90)),   # ammo orange
            (0.83, 1.00, (36, 40, 44)),     # radio black/iron
        ]
        y0 = int(h * 0.55)
        for u0, u1, rgb in swatches:
            x0, x1 = int(half_w * u0), int(half_w * u1)
            arr_r[y0:, x0:x1] = rgb
        im_r = Image.fromarray(arr_r)
    atlas = Image.new("RGB", (half_w * 2, h))
    atlas.paste(im_l, (0, 0))
    atlas.paste(im_r, (half_w, 0))
    out = io.BytesIO()
    atlas.save(out, format="JPEG", quality=88, optimize=True)
    return out.getvalue()


def smooth_taubin(pos, tris, iters=2, lam=0.30, mu=-0.31):
    if len(tris) == 0 or iters <= 0:
        return pos
    q = np.round(pos * 1000.0).astype(np.int64)
    _, inv = np.unique(q, axis=0, return_inverse=True)
    nw = int(inv.max()) + 1
    wp = np.zeros((nw, 3), dtype=np.float32)
    cnt = np.bincount(inv, minlength=nw).astype(np.float32)[:, None]
    for k in range(3):
        wp[:, k] = np.bincount(inv, weights=pos[:, k], minlength=nw) / np.maximum(cnt[:, 0], 1.0)
    wt = inv[tris]
    edges = np.sort(np.vstack([wt[:, [0, 1]], wt[:, [1, 2]], wt[:, [2, 0]]]), axis=1)
    ue, ec = np.unique(edges, axis=0, return_counts=True)
    pinned = np.zeros(nw, dtype=bool)
    bd = ue[ec == 1]
    if len(bd) > 0:
        pinned[bd[:, 0]] = True
        pinned[bd[:, 1]] = True
    src = np.concatenate([ue[:, 0], ue[:, 1]])
    dst = np.concatenate([ue[:, 1], ue[:, 0]])
    deg = np.bincount(src, minlength=nw).astype(np.float32)
    vdeg = np.maximum(deg, 1.0)[:, None]
    free = (~pinned) & (deg > 0)
    for _ in range(iters):
        for fac in (lam, mu):
            avg = np.zeros_like(wp)
            for k in range(3):
                np.add.at(avg[:, k], src, wp[dst, k])
            avg /= vdeg
            wp[free] += (avg[free] - wp[free]) * fac
    return wp[inv].astype(np.float32)


def recompute_smooth_normals_skinned(pos, uv, tris, joints=None, weights=None, crease_deg=35.0):
    if len(tris) == 0:
        return pos, np.zeros_like(pos), uv, joints, weights, tris
    cos_t = math.cos(math.radians(crease_deg))
    q = np.round(pos * 1000.0).astype(np.int64)
    _, winv = np.unique(q, axis=0, return_inverse=True)

    p0, p1, p2 = pos[tris[:, 0]], pos[tris[:, 1]], pos[tris[:, 2]]
    fv = np.cross(p1 - p0, p2 - p0)
    fl = np.linalg.norm(fv, axis=1, keepdims=True)
    fu = np.where(fl > 1e-8, fv / np.maximum(fl, 1e-8), np.array([[0.0, 1.0, 0.0]], dtype=np.float32))

    nt = len(tris)
    corners = np.arange(nt * 3, dtype=np.int32)
    tids = corners // 3
    ovids = tris.reshape(-1)
    wids = winv[ovids]
    order = np.argsort(wids, kind="mergesort")
    sw = wids[order]
    sc = corners[order]
    breaks = np.flatnonzero(np.diff(sw)) + 1
    starts = np.concatenate([[0], breaks])
    ends = np.concatenate([breaks, [len(sw)]])

    cnorm = np.zeros((nt * 3, 3), dtype=np.float32)
    cgid = np.empty(nt * 3, dtype=np.int32)
    ng = 0
    for s, e in zip(starts, ends):
        if e - s == 1:
            c0 = sc[s]
            cnorm[c0] = fu[tids[c0]]
            cgid[c0] = ng
            ng += 1
            continue
        cs = sc[s:e]
        tl = tids[cs]
        f_u, f_w = fu[tl], fv[tl]
        m = len(cs)
        vis = [False] * m
        for i in range(m):
            if vis[i]:
                continue
            dq = [i]
            vis[i] = True
            grp = [i]
            while dq:
                cur = dq.pop()
                dots = f_u @ f_u[cur]
                for j in range(m):
                    if not vis[j] and dots[j] >= cos_t:
                        vis[j] = True
                        dq.append(j)
                        grp.append(j)
            ns = f_w[grp].sum(axis=0)
            nl = float(np.linalg.norm(ns))
            nf = (ns / nl) if nl > 1e-8 else f_u[grp[0]]
            for idx_g in grp:
                cnorm[cs[idx_g]] = nf
                cgid[cs[idx_g]] = ng
            ng += 1

    keys = np.column_stack([ovids, cgid])
    _, uidx, icorn = np.unique(keys, axis=0, return_index=True, return_inverse=True)
    src_idx = ovids[uidx]
    out_j = joints[src_idx] if joints is not None else None
    out_w = weights[src_idx] if weights is not None else None
    return (
        pos[src_idx].astype(np.float32),
        cnorm[uidx].astype(np.float32),
        uv[src_idx].astype(np.float32),
        out_j,
        out_w,
        icorn.reshape(-1, 3).astype(np.uint32),
    )


def decimate_mesh(pos, uv, tris, cell, uv_quant, joints=None, weights=None, n_bones=34):
    used_v, remapped = np.unique(tris.reshape(-1), return_inverse=True)
    remapped = remapped.reshape(-1, 3)
    vp = pos[used_v]
    vu = uv[used_v]

    gp = np.floor(vp / cell).astype(np.int64)
    _, inv_xyz = np.unique(gp, axis=0, return_inverse=True)
    m_xyz = int(inv_xyz.max()) + 1
    c_xyz = np.bincount(inv_xyz, minlength=m_xyz).astype(np.float32)[:, None]
    shared_p = np.zeros((m_xyz, 3), dtype=np.float32)
    for k in range(3):
        shared_p[:, k] = np.bincount(inv_xyz, weights=vp[:, k], minlength=m_xyz)
    shared_p /= c_xyz

    gu = np.floor(vu * uv_quant).astype(np.int64)
    # Keep left vs right atlas half separate cleanly by side bit
    atlas_side = (vu[:, 0] >= 0.5).astype(np.int64)
    _, inv_vtx = np.unique(np.column_stack([inv_xyz, gu, atlas_side]), axis=0, return_inverse=True)
    m_vtx = int(inv_vtx.max()) + 1

    out_p = np.zeros((m_vtx, 3), dtype=np.float32)
    for k in range(3):
        out_p[:, k] = np.bincount(inv_vtx, weights=shared_p[inv_xyz, k], minlength=m_vtx)
    c_vtx = np.bincount(inv_vtx, minlength=m_vtx).astype(np.float32)[:, None]
    out_p /= c_vtx

    out_u = np.zeros((m_vtx, 2), dtype=np.float32)
    for k in range(2):
        out_u[:, k] = np.bincount(inv_vtx, weights=vu[:, k], minlength=m_vtx)
    out_u /= c_vtx

    out_j, out_w = None, None
    if joints is not None and weights is not None:
        vj = joints[used_v]
        vw = weights[used_v]
        bw = np.zeros((m_vtx, n_bones), dtype=np.float32)
        for s in range(4):
            np.add.at(bw, (inv_vtx, vj[:, s]), vw[:, s])
        top4 = np.argsort(-bw, axis=1)[:, :4].astype(np.uint8)
        top_w = np.take_along_axis(bw, top4.astype(np.int64), axis=1)
        wsum = top_w.sum(axis=1, keepdims=True)
        out_w = np.where(wsum > 1e-6, top_w / np.maximum(wsum, 1e-6), np.array([[1.0, 0.0, 0.0, 0.0]], dtype=np.float32))
        out_j = top4

    ntris = inv_vtx[remapped].astype(np.uint32)
    a, b, c = ntris[:, 0], ntris[:, 1], ntris[:, 2]
    ntris = ntris[(a != b) & (b != c) & (a != c)]
    v0, v1, v2 = out_p[ntris[:, 0]], out_p[ntris[:, 1]], out_p[ntris[:, 2]]
    area2 = np.linalg.norm(np.cross(v1 - v0, v2 - v0), axis=1)
    ntris = ntris[area2 > 1e-8]

    # Compact to only vertices actually referenced by surviving triangles
    uv2, r2 = np.unique(ntris.reshape(-1), return_inverse=True)
    out_p = out_p[uv2]
    out_u = out_u[uv2]
    if out_j is not None:
        out_j = out_j[uv2]
        out_w = out_w[uv2]
    ntris = r2.reshape(-1, 3).astype(np.uint32)

    out_p = smooth_taubin(out_p, ntris, iters=2, lam=0.28, mu=-0.29)
    return recompute_smooth_normals_skinned(out_p, out_u, ntris, out_j, out_w, crease_deg=35.0)


def main():
    b0, b1, p0, p1, ibm, imgs, extras0 = read_soldier_glb(SRC_GLB)
    print(f"Loaded Soldier.glb: body={len(b0['tris'])+len(b1['tris']):,} tris, pack={len(p0['tris'])+len(p1['tris']):,} tris")

    # Build 2x1 atlased textures so each soldier body & backpack needs ONLY 1 material (1 draw call)!
    body_atlas = make_2x1_atlas(imgs[0], imgs[1], half_w=512, h=512)
    # linear [0.24, 0.23, 0.17] -> sRGB approx (135, 132, 114) + bottom role swatches
    pack_atlas = make_2x1_atlas(imgs[2], (135, 132, 114), half_w=256, h=256, role_swatches=True)

    def merge_pair(left, right, skinned):
        n0 = len(left["pos"])
        u0 = left["uv"].copy()
        u0[:, 0] = u0[:, 0] * 0.48 + 0.01
        u1 = right["uv"].copy()
        u1[:, 0] = u1[:, 0] * 0.48 + 0.51
        if not skinned:
            # Keep backpack pad strictly inside top right half (v in [0.05..0.45]) away from role swatches!
            u1[:, 1] = u1[:, 1] * 0.40 + 0.05
        pos = np.vstack([left["pos"], right["pos"]])
        uv = np.vstack([u0, u1])
        tris = np.vstack([left["tris"], right["tris"] + n0])
        if skinned:
            joints = np.vstack([left["joints"], right["joints"]])
            weights = np.vstack([left["weights"], right["weights"]])
            return pos, uv, tris, joints, weights
        return pos, uv, tris

    b_pos, b_uv, b_tris, b_j, b_w = merge_pair(b0, b1, skinned=True)
    k_pos, k_uv, k_tris = merge_pair(p0, p1, skinned=False)

    # Decimate 3 LOD tiers (coordinates are in Soldier.glb units ~1.7m tall)
    # LOD0 ~3,600 body + ~280 pack -> ~3,880/soldier (~19.4k for 5 crew)
    # LOD1 ~1,000 body + ~100 pack -> ~1,100/soldier (~5.5k for 5 crew)
    # LOD2 ~320 body (+ minimal 12-tri pack or omitted) -> ~320/soldier (~1.6k for 5 crew)
    body_lods = []
    pack_lods = []
    for tier, b_cell, b_uvq, k_cell, k_uvq in [
        (0, 0.056, 13.0, 0.075, 10.0),
        (1, 0.092, 10.0, 0.130, 8.0),
        (2, 0.172, 6.0, 0.240, 4.0),
    ]:
        bl = decimate_mesh(b_pos, b_uv, b_tris, b_cell, b_uvq, joints=b_j, weights=b_w)
        kl = decimate_mesh(k_pos, k_uv, k_tris, k_cell, k_uvq)
        body_lods.append(bl)
        pack_lods.append(kl)
        print(f"  Soldier LOD{tier}: body={len(bl[5]):5,} tris, backpack={len(kl[5]):4,} tris")

    # Pack binary GLB container saved at M777_Soldier_LOD.dat
    bin_chunks, buffer_views, accessors, meshes = [], [], [], []

    def pad4():
        rem = sum(len(x) for x in bin_chunks) % 4
        if rem:
            bin_chunks.append(b"\x00" * (4 - rem))

    def push_bv(raw, target=None):
        pad4()
        off = sum(len(x) for x in bin_chunks)
        bin_chunks.append(raw)
        bv = {"buffer": 0, "byteOffset": off, "byteLength": len(raw)}
        if target is not None:
            bv["target"] = target
        buffer_views.append(bv)
        return len(buffer_views) - 1

    def push_acc(arr, atype, ctype, minmax=False, target=None):
        bv = push_bv(arr.tobytes(), target=target)
        acc = {"bufferView": bv, "byteOffset": 0, "componentType": ctype, "count": int(len(arr)), "type": atype}
        if minmax and len(arr) > 0:
            acc["min"] = arr.min(axis=0).astype(float).tolist()
            acc["max"] = arr.max(axis=0).astype(float).tolist()
        accessors.append(acc)
        return len(accessors) - 1

    img_body_bv = push_bv(body_atlas)
    img_pack_bv = push_bv(pack_atlas)
    ibm_acc = push_acc(ibm.reshape(-1, 16).astype(np.float32), "MAT4", 5126)

    for tier in (0, 1, 2):
        bp, bn, bu, bj, bw, bt = body_lods[tier]
        meshes.append({
            "name": f"Soldier_Mesh_LOD{tier}",
            "primitives": [{
                "attributes": {
                    "POSITION": push_acc(bp.astype(np.float32), "VEC3", 5126, True, 34962),
                    "NORMAL": push_acc(bn.astype(np.float32), "VEC3", 5126, False, 34962),
                    "TEXCOORD_0": push_acc(bu.astype(np.float32), "VEC2", 5126, False, 34962),
                    "JOINTS_0": push_acc(bj.astype(np.uint8), "VEC4", 5121, False, 34962),
                    "WEIGHTS_0": push_acc(bw.astype(np.float32), "VEC4", 5126, False, 34962),
                },
                "indices": push_acc(bt.reshape(-1).astype(np.uint32), "SCALAR", 5125, False, 34963),
                "material": 0,
                "mode": 4,
            }],
        })
        kp, kn, ku, _, _, kt = pack_lods[tier]
        meshes.append({
            "name": f"Soldier_Backpack_LOD{tier}",
            "primitives": [{
                "attributes": {
                    "POSITION": push_acc(kp.astype(np.float32), "VEC3", 5126, True, 34962),
                    "NORMAL": push_acc(kn.astype(np.float32), "VEC3", 5126, False, 34962),
                    "TEXCOORD_0": push_acc(ku.astype(np.float32), "VEC2", 5126, False, 34962),
                },
                "indices": push_acc(kt.reshape(-1).astype(np.uint32), "SCALAR", 5125, False, 34963),
                "material": 1,
                "mode": 4,
            }],
        })

    pad4()
    bin_bytes = b"".join(bin_chunks)
    gltf = {
        "asset": {"version": "2.0", "generator": "optimize-m777-soldier.py"},
        "scene": 0,
        "scenes": [{"name": "Scene", "nodes": [0]}],
        "nodes": [{"name": "Soldier_LOD_Root", "extras": {
            "rawBonesMeta": extras0["rawBonesMeta"],
            "mocapPoses": extras0["mocapPoses"],
            "ibmAccessor": ibm_acc,
        }}],
        "meshes": meshes,
        "materials": [
            {"name": "m777_soldier_atlas_mat", "pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1], "baseColorTexture": {"index": 0}, "metallicFactor": 0.08, "roughnessFactor": 0.84}},
            {"name": "m777_backpack_atlas_mat", "pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 1], "baseColorTexture": {"index": 1}, "metallicFactor": 0.06, "roughnessFactor": 0.78}},
        ],
        "textures": [{"sampler": 0, "source": 0}, {"sampler": 0, "source": 1}],
        "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071}],
        "images": [
            {"bufferView": img_body_bv, "mimeType": "image/jpeg", "name": "soldier_body_atlas"},
            {"bufferView": img_pack_bv, "mimeType": "image/jpeg", "name": "soldier_pack_atlas"},
        ],
        "buffers": [{"byteLength": len(bin_bytes)}],
        "bufferViews": buffer_views,
        "accessors": accessors,
    }
    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    if len(json_bytes) % 4:
        json_bytes += b" " * (4 - (len(json_bytes) % 4))
    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_bytes)
    with open(OUT_DAT, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, total_len))
        f.write(struct.pack("<II", len(json_bytes), 0x4E4F534A))
        f.write(json_bytes)
        f.write(struct.pack("<II", len(bin_bytes), 0x004E4942))
        f.write(bin_bytes)
    print(f"Wrote {OUT_DAT}: {os.path.getsize(OUT_DAT) / 1024:.1f} KB")


if __name__ == "__main__":
    main()
