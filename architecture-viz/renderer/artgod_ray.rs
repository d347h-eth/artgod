// Zero-dependency multi-threaded PBR + architectural 3D raytracer for ArtGod visualizations.
// Compiles cleanly with `rustc -C opt-level=3 -C target-cpu=native artgod_ray.rs -o artgod_ray`.

use std::env;
use std::f32::consts::PI;
use std::fs::File;
use std::io::{BufRead, BufReader, BufWriter, Write};
use std::sync::Arc;
use std::thread;
use std::time::Instant;

#[derive(Clone, Copy, Debug, Default)]
struct Vec3 {
    x: f32,
    y: f32,
    z: f32,
}

impl Vec3 {
    #[inline]
    const fn new(x: f32, y: f32, z: f32) -> Self {
        Self { x, y, z }
    }
    #[inline]
    fn splat(v: f32) -> Self {
        Self::new(v, v, v)
    }
    #[inline]
    fn add(self, o: Self) -> Self {
        Self::new(self.x + o.x, self.y + o.y, self.z + o.z)
    }
    #[inline]
    fn sub(self, o: Self) -> Self {
        Self::new(self.x - o.x, self.y - o.y, self.z - o.z)
    }
    #[inline]
    fn mul(self, s: f32) -> Self {
        Self::new(self.x * s, self.y * s, self.z * s)
    }
    #[inline]
    fn hadamard(self, o: Self) -> Self {
        Self::new(self.x * o.x, self.y * o.y, self.z * o.z)
    }
    #[inline]
    fn dot(self, o: Self) -> f32 {
        self.x * o.x + self.y * o.y + self.z * o.z
    }
    #[inline]
    fn cross(self, o: Self) -> Self {
        Self::new(
            self.y * o.z - self.z * o.y,
            self.z * o.x - self.x * o.z,
            self.x * o.y - self.y * o.x,
        )
    }
    #[inline]
    fn len_sq(self) -> f32 {
        self.dot(self)
    }
    #[inline]
    fn len(self) -> f32 {
        self.len_sq().sqrt()
    }
    #[inline]
    fn norm(self) -> Self {
        let l = self.len();
        if l > 1e-8 {
            self.mul(1.0 / l)
        } else {
            Self::new(0.0, 1.0, 0.0)
        }
    }
    #[inline]
    fn min(self, o: Self) -> Self {
        Self::new(self.x.min(o.x), self.y.min(o.y), self.z.min(o.z))
    }
    #[inline]
    fn max(self, o: Self) -> Self {
        Self::new(self.x.max(o.x), self.y.max(o.y), self.z.max(o.z))
    }
    #[inline]
    fn lerp(self, o: Self, t: f32) -> Self {
        self.mul(1.0 - t).add(o.mul(t))
    }
    #[inline]
    fn rot_y(self, cos_a: f32, sin_a: f32) -> Self {
        Self::new(
            self.x * cos_a + self.z * sin_a,
            self.y,
            -self.x * sin_a + self.z * cos_a,
        )
    }
    #[inline]
    fn inv_rot_y(self, cos_a: f32, sin_a: f32) -> Self {
        Self::new(
            self.x * cos_a - self.z * sin_a,
            self.y,
            self.x * sin_a + self.z * cos_a,
        )
    }
    #[inline]
    fn axis(&self, a: usize) -> f32 {
        match a {
            0 => self.x,
            1 => self.y,
            _ => self.z,
        }
    }
}

#[derive(Clone, Copy)]
struct Aabb {
    min: Vec3,
    max: Vec3,
}

impl Aabb {
    fn empty() -> Self {
        Self {
            min: Vec3::splat(f32::INFINITY),
            max: Vec3::splat(f32::NEG_INFINITY),
        }
    }
    fn union(self, o: Self) -> Self {
        Self {
            min: self.min.min(o.min),
            max: self.max.max(o.max),
        }
    }
    fn expand_point(self, p: Vec3) -> Self {
        Self {
            min: self.min.min(p),
            max: self.max.max(p),
        }
    }
    fn center(&self) -> Vec3 {
        self.min.add(self.max).mul(0.5)
    }
    #[inline]
    fn hit(&self, ro: Vec3, inv_rd: Vec3, t_max: f32) -> Option<f32> {
        let tx1 = (self.min.x - ro.x) * inv_rd.x;
        let tx2 = (self.max.x - ro.x) * inv_rd.x;
        let mut tmin = tx1.min(tx2);
        let mut tmax = tx1.max(tx2);

        let ty1 = (self.min.y - ro.y) * inv_rd.y;
        let ty2 = (self.max.y - ro.y) * inv_rd.y;
        tmin = tmin.max(ty1.min(ty2));
        tmax = tmax.min(ty1.max(ty2));

        let tz1 = (self.min.z - ro.z) * inv_rd.z;
        let tz2 = (self.max.z - ro.z) * inv_rd.z;
        tmin = tmin.max(tz1.min(tz2));
        tmax = tmax.min(tz1.max(tz2));

        if tmax >= tmin.max(0.0) && tmin < t_max {
            Some(tmin.max(0.0))
        } else {
            None
        }
    }
}

#[derive(Clone, Copy)]
struct Material {
    albedo: Vec3,
    emission: Vec3,
    metallic: f32,
    roughness: f32,
    opacity: f32,       // < 1.0 = architectural glass/translucent shell
    edge_color: Vec3,
    edge_strength: f32, // procedural chamfer/edge highlight intensity
    grid_scale: f32,    // > 0 = subtle technical top-surface grid etching
}

#[derive(Clone, Copy)]
enum Shape {
    Box {
        center: Vec3,
        half: Vec3,
        cos_y: f32,
        sin_y: f32,
    },
    Hex {
        center: Vec3,
        radius: f32, // flat-to-flat apothem = radius * cos(30deg)
        half_h: f32,
        cos_y: f32,
        sin_y: f32,
    },
    Cyl {
        center: Vec3,
        radius: f32,
        half_h: f32,
    },
    Tube {
        a: Vec3,
        b: Vec3,
        radius: f32,
    },
    Sphere {
        center: Vec3,
        radius: f32,
    },
}

#[derive(Clone, Copy)]
struct Prim {
    shape: Shape,
    mat_idx: usize,
    aabb: Aabb,
}

struct Hit {
    t: f32,
    pos: Vec3,
    normal: Vec3,
    mat_idx: usize,
    edge_factor: f32,
    local_xz: (f32, f32),
    is_top: bool,
}

impl Prim {
    fn compute_aabb(shape: &Shape) -> Aabb {
        match *shape {
            Shape::Box {
                center,
                half,
                cos_y,
                sin_y,
            } => {
                let rx = half.x * cos_y.abs() + half.z * sin_y.abs();
                let rz = half.x * sin_y.abs() + half.z * cos_y.abs();
                let ext = Vec3::new(rx, half.y, rz);
                Aabb {
                    min: center.sub(ext),
                    max: center.add(ext),
                }
            }
            Shape::Hex {
                center,
                radius,
                half_h,
                ..
            } => {
                let ext = Vec3::new(radius, half_h, radius);
                Aabb {
                    min: center.sub(ext),
                    max: center.add(ext),
                }
            }
            Shape::Cyl {
                center,
                radius,
                half_h,
            } => {
                let ext = Vec3::new(radius, half_h, radius);
                Aabb {
                    min: center.sub(ext),
                    max: center.add(ext),
                }
            }
            Shape::Tube { a, b, radius } => {
                let pad = Vec3::splat(radius);
                Aabb {
                    min: a.min(b).sub(pad),
                    max: a.max(b).add(pad),
                }
            }
            Shape::Sphere { center, radius } => {
                let pad = Vec3::splat(radius);
                Aabb {
                    min: center.sub(pad),
                    max: center.add(pad),
                }
            }
        }
    }

    fn intersect(&self, ro: Vec3, rd: Vec3, t_min: f32, t_max: f32) -> Option<Hit> {
        match self.shape {
            Shape::Box {
                center,
                half,
                cos_y,
                sin_y,
            } => {
                let lro = ro.sub(center).inv_rot_y(cos_y, sin_y);
                let lrd = rd.inv_rot_y(cos_y, sin_y);

                let mut t0 = t_min;
                let mut t1 = t_max;
                let mut hit_axis = 0usize;
                let mut hit_sign = 1.0f32;

                for axis in 0..3 {
                    let o = lro.axis(axis);
                    let d = lrd.axis(axis);
                    let h = half.axis(axis);
                    if d.abs() < 1e-8 {
                        if o < -h || o > h {
                            return None;
                        }
                    } else {
                        let inv = 1.0 / d;
                        let mut ta = (-h - o) * inv;
                        let mut tb = (h - o) * inv;
                        let mut s = -1.0;
                        if ta > tb {
                            std::mem::swap(&mut ta, &mut tb);
                            s = 1.0;
                        }
                        if ta > t0 {
                            t0 = ta;
                            hit_axis = axis;
                            hit_sign = s;
                        }
                        if tb < t1 {
                            t1 = tb;
                        }
                        if t0 > t1 {
                            return None;
                        }
                    }
                }
                if t0 <= t_min || t0 >= t_max {
                    return None;
                }
                let lp = lro.add(lrd.mul(t0));
                let ln = match hit_axis {
                    0 => Vec3::new(hit_sign, 0.0, 0.0),
                    1 => Vec3::new(0.0, hit_sign, 0.0),
                    _ => Vec3::new(0.0, 0.0, hit_sign),
                };
                // Compute distance to closest edge on hit face for razor architectural bevel highlight.
                let (da, db) = match hit_axis {
                    0 => (half.y - lp.y.abs(), half.z - lp.z.abs()),
                    1 => (half.x - lp.x.abs(), half.z - lp.z.abs()),
                    _ => (half.x - lp.x.abs(), half.y - lp.y.abs()),
                };
                let edge_dist = da.min(db).max(0.0);
                let bevel_w = (half.x.min(half.y).min(half.z) * 0.18).clamp(0.014, 0.065);
                let edge_factor = (1.0 - (edge_dist / bevel_w).min(1.0)).powi(2);

                Some(Hit {
                    t: t0,
                    pos: ro.add(rd.mul(t0)),
                    normal: ln.rot_y(cos_y, sin_y),
                    mat_idx: self.mat_idx,
                    edge_factor,
                    local_xz: (lp.x, lp.z),
                    is_top: hit_axis == 1 && hit_sign > 0.0,
                })
            }
            Shape::Hex {
                center,
                radius,
                half_h,
                cos_y,
                sin_y,
            } => {
                // Intersect convex prism bounded by 3 pairs of opposing hex normals + Y slabs.
                let lro = ro.sub(center).inv_rot_y(cos_y, sin_y);
                let lrd = rd.inv_rot_y(cos_y, sin_y);
                let apothem = radius * 0.8660254;
                // 3 axial normal pairs in XZ + Y axis
                const NORMALS: [(f32, f32, f32); 4] = [
                    (0.0, 1.0, 0.0),
                    (0.0, 0.0, 1.0),
                    (0.8660254, 0.0, 0.5),
                    (-0.8660254, 0.0, 0.5),
                ];
                let extents = [half_h, apothem, apothem, apothem];

                let mut t0 = t_min;
                let mut t1 = t_max;
                let mut hit_i = 0usize;
                let mut hit_sign = 1.0f32;

                for i in 0..4 {
                    let n = Vec3::new(NORMALS[i].0, NORMALS[i].1, NORMALS[i].2);
                    let o = lro.dot(n);
                    let d = lrd.dot(n);
                    let h = extents[i];
                    if d.abs() < 1e-8 {
                        if o < -h || o > h {
                            return None;
                        }
                    } else {
                        let inv = 1.0 / d;
                        let mut ta = (-h - o) * inv;
                        let mut tb = (h - o) * inv;
                        let mut s = -1.0;
                        if ta > tb {
                            std::mem::swap(&mut ta, &mut tb);
                            s = 1.0;
                        }
                        if ta > t0 {
                            t0 = ta;
                            hit_i = i;
                            hit_sign = s;
                        }
                        if tb < t1 {
                            t1 = tb;
                        }
                        if t0 > t1 {
                            return None;
                        }
                    }
                }
                if t0 <= t_min || t0 >= t_max {
                    return None;
                }
                let lp = lro.add(lrd.mul(t0));
                let ln = Vec3::new(NORMALS[hit_i].0, NORMALS[hit_i].1, NORMALS[hit_i].2)
                    .mul(hit_sign);
                // Distance to nearest neighboring plane gives crisp hex rib highlight.
                let mut min_dist = f32::INFINITY;
                for i in 0..4 {
                    if i == hit_i {
                        continue;
                    }
                    let n = Vec3::new(NORMALS[i].0, NORMALS[i].1, NORMALS[i].2);
                    let d = extents[i] - lp.dot(n).abs();
                    if d < min_dist {
                        min_dist = d;
                    }
                }
                let bevel_w = (radius.min(half_h) * 0.16).clamp(0.016, 0.07);
                let edge_factor = (1.0 - (min_dist.max(0.0) / bevel_w).min(1.0)).powi(2);

                Some(Hit {
                    t: t0,
                    pos: ro.add(rd.mul(t0)),
                    normal: ln.rot_y(cos_y, sin_y),
                    mat_idx: self.mat_idx,
                    edge_factor,
                    local_xz: (lp.x, lp.z),
                    is_top: hit_i == 0 && hit_sign > 0.0,
                })
            }
            Shape::Cyl {
                center,
                radius,
                half_h,
            } => {
                let o = ro.sub(center);
                let mut best_t = t_max;
                let mut best_n = Vec3::new(0.0, 1.0, 0.0);
                let mut best_edge = 0.0f32;
                let mut best_top = false;
                let mut best_xz = (0.0, 0.0);
                let mut found = false;

                // Side wall
                let a = rd.x * rd.x + rd.z * rd.z;
                if a > 1e-8 {
                    let b = o.x * rd.x + o.z * rd.z;
                    let c = o.x * o.x + o.z * o.z - radius * radius;
                    let disc = b * b - a * c;
                    if disc >= 0.0 {
                        let s = disc.sqrt();
                        for t in [(-b - s) / a, (-b + s) / a] {
                            if t > t_min && t < best_t {
                                let y = o.y + rd.y * t;
                                if y.abs() <= half_h {
                                    let px = o.x + rd.x * t;
                                    let pz = o.z + rd.z * t;
                                    best_t = t;
                                    best_n = Vec3::new(px / radius, 0.0, pz / radius);
                                    let d = (half_h - y.abs()).max(0.0);
                                    let bw = (radius.min(half_h) * 0.16).clamp(0.015, 0.06);
                                    best_edge = (1.0 - (d / bw).min(1.0)).powi(2);
                                    best_top = false;
                                    best_xz = (px, pz);
                                    found = true;
                                    break;
                                }
                            }
                        }
                    }
                }
                // Top and bottom caps
                if rd.y.abs() > 1e-8 {
                    for (cap_y, ny) in [(half_h, 1.0f32), (-half_h, -1.0f32)] {
                        let t = (cap_y - o.y) / rd.y;
                        if t > t_min && t < best_t {
                            let px = o.x + rd.x * t;
                            let pz = o.z + rd.z * t;
                            let r2 = px * px + pz * pz;
                            if r2 <= radius * radius {
                                best_t = t;
                                best_n = Vec3::new(0.0, ny, 0.0);
                                let d = (radius - r2.sqrt()).max(0.0);
                                let bw = (radius * 0.12).clamp(0.015, 0.06);
                                best_edge = (1.0 - (d / bw).min(1.0)).powi(2);
                                best_top = ny > 0.0;
                                best_xz = (px, pz);
                                found = true;
                            }
                        }
                    }
                }
                if found {
                    Some(Hit {
                        t: best_t,
                        pos: ro.add(rd.mul(best_t)),
                        normal: best_n,
                        mat_idx: self.mat_idx,
                        edge_factor: best_edge,
                        local_xz: best_xz,
                        is_top: best_top,
                    })
                } else {
                    None
                }
            }
            Shape::Tube { a, b, radius } => {
                // Analytical capsule (cylinder with rounded endcaps) for silky 3D conduits.
                let ba = b.sub(a);
                let oa = ro.sub(a);
                let baba = ba.dot(ba);
                if baba < 1e-8 {
                    return None;
                }
                let bard = ba.dot(rd);
                let baoa = ba.dot(oa);
                let rdoa = rd.dot(oa);
                let oaoa = oa.dot(oa);

                let qa = baba - bard * bard;
                let qb = baba * rdoa - baoa * bard;
                let qc = baba * oaoa - baoa * baoa - radius * radius * baba;
                let mut h = qb * qb - qa * qc;
                let mut hit_t = None;
                if h >= 0.0 && qa.abs() > 1e-8 {
                    let t = (-qb - h.sqrt()) / qa;
                    let y = baoa + t * bard;
                    if y > 0.0 && y < baba {
                        if t > t_min && t < t_max {
                            hit_t = Some(t);
                        }
                    } else {
                        let oc = if y <= 0.0 { oa } else { ro.sub(b) };
                        let b2 = rd.dot(oc);
                        let c2 = oc.dot(oc) - radius * radius;
                        h = b2 * b2 - c2;
                        if h >= 0.0 {
                            let tc = -b2 - h.sqrt();
                            if tc > t_min && tc < t_max {
                                hit_t = Some(tc);
                            }
                        }
                    }
                }
                if let Some(t) = hit_t {
                    let pos = ro.add(rd.mul(t));
                    let pa = pos.sub(a);
                    let frac = (pa.dot(ba) / baba).clamp(0.0, 1.0);
                    let n = pa.sub(ba.mul(frac)).norm();
                    Some(Hit {
                        t,
                        pos,
                        normal: n,
                        mat_idx: self.mat_idx,
                        edge_factor: 0.0,
                        local_xz: (pos.x, pos.z),
                        is_top: false,
                    })
                } else {
                    None
                }
            }
            Shape::Sphere { center, radius } => {
                let oc = ro.sub(center);
                let b = oc.dot(rd);
                let c = oc.dot(oc) - radius * radius;
                let disc = b * b - c;
                if disc < 0.0 {
                    return None;
                }
                let s = disc.sqrt();
                let mut t = -b - s;
                if t <= t_min {
                    t = -b + s;
                }
                if t <= t_min || t >= t_max {
                    return None;
                }
                let pos = ro.add(rd.mul(t));
                Some(Hit {
                    t,
                    pos,
                    normal: pos.sub(center).mul(1.0 / radius),
                    mat_idx: self.mat_idx,
                    edge_factor: 0.0,
                    local_xz: (pos.x, pos.z),
                    is_top: false,
                })
            }
        }
    }
}

enum BvhNode {
    Leaf {
        aabb: Aabb,
        start: usize,
        count: usize,
    },
    Internal {
        aabb: Aabb,
        left: usize,
        right: usize,
    },
}

struct Bvh {
    nodes: Vec<BvhNode>,
    prims: Vec<Prim>,
}

impl Bvh {
    fn build(mut prims: Vec<Prim>) -> Self {
        let mut nodes = Vec::with_capacity(prims.len() * 2);
        if !prims.is_empty() {
            let len = prims.len();
            Self::build_rec(&mut nodes, &mut prims, 0, len);
        }
        Self { nodes, prims }
    }

    fn build_rec(nodes: &mut Vec<BvhNode>, prims: &mut [Prim], start: usize, end: usize) -> usize {
        let mut aabb = Aabb::empty();
        let mut cbox = Aabb::empty();
        for p in &prims[start..end] {
            aabb = aabb.union(p.aabb);
            cbox = cbox.expand_point(p.aabb.center());
        }
        let count = end - start;
        let idx = nodes.len();
        if count <= 4 {
            nodes.push(BvhNode::Leaf { aabb, start, count });
            return idx;
        }
        let ext = cbox.max.sub(cbox.min);
        let axis = if ext.x >= ext.y && ext.x >= ext.z {
            0
        } else if ext.y >= ext.z {
            1
        } else {
            2
        };
        let mid = start + count / 2;
        prims[start..end].select_nth_unstable_by(mid - start, |a, b| {
            a.aabb
                .center()
                .axis(axis)
                .total_cmp(&b.aabb.center().axis(axis))
        });
        nodes.push(BvhNode::Leaf {
            aabb,
            start: 0,
            count: 0,
        });
        let left = Self::build_rec(nodes, prims, start, mid);
        let right = Self::build_rec(nodes, prims, mid, end);
        nodes[idx] = BvhNode::Internal { aabb, left, right };
        idx
    }

    fn trace(&self, ro: Vec3, rd: Vec3, t_min: f32, mut t_max: f32) -> Option<Hit> {
        if self.nodes.is_empty() {
            return None;
        }
        let inv_rd = Vec3::new(
            if rd.x.abs() > 1e-9 { 1.0 / rd.x } else { 1e9 },
            if rd.y.abs() > 1e-9 { 1.0 / rd.y } else { 1e9 },
            if rd.z.abs() > 1e-9 { 1.0 / rd.z } else { 1e9 },
        );
        let mut stack = [0usize; 64];
        let mut sp = 0usize;
        stack[sp] = 0;
        sp += 1;

        let mut best: Option<Hit> = None;

        while sp > 0 {
            sp -= 1;
            let node_idx = stack[sp];
            match self.nodes[node_idx] {
                BvhNode::Leaf { aabb, start, count } => {
                    if aabb.hit(ro, inv_rd, t_max).is_none() {
                        continue;
                    }
                    for i in start..(start + count) {
                        if let Some(h) = self.prims[i].intersect(ro, rd, t_min, t_max) {
                            t_max = h.t;
                            best = Some(h);
                        }
                    }
                }
                BvhNode::Internal { aabb, left, right } => {
                    if aabb.hit(ro, inv_rd, t_max).is_none() {
                        continue;
                    }
                    let dl = self.node_aabb(left).hit(ro, inv_rd, t_max);
                    let dr = self.node_aabb(right).hit(ro, inv_rd, t_max);
                    match (dl, dr) {
                        (Some(tl), Some(tr)) => {
                            if tl < tr {
                                stack[sp] = right;
                                stack[sp + 1] = left;
                            } else {
                                stack[sp] = left;
                                stack[sp + 1] = right;
                            }
                            sp += 2;
                        }
                        (Some(_), None) => {
                            stack[sp] = left;
                            sp += 1;
                        }
                        (None, Some(_)) => {
                            stack[sp] = right;
                            sp += 1;
                        }
                        (None, None) => {}
                    }
                }
            }
        }
        best
    }

    fn occluded(&self, ro: Vec3, rd: Vec3, t_min: f32, t_max: f32, mats: &[Material]) -> f32 {
        // Returns transmission factor (0.0 = opaque shadow, 1.0 = unoccluded, partial for glass).
        if self.nodes.is_empty() {
            return 1.0;
        }
        let inv_rd = Vec3::new(
            if rd.x.abs() > 1e-9 { 1.0 / rd.x } else { 1e9 },
            if rd.y.abs() > 1e-9 { 1.0 / rd.y } else { 1e9 },
            if rd.z.abs() > 1e-9 { 1.0 / rd.z } else { 1e9 },
        );
        let mut stack = [0usize; 64];
        let mut sp = 0usize;
        stack[sp] = 0;
        sp += 1;
        let mut trans = 1.0f32;

        while sp > 0 {
            sp -= 1;
            let node_idx = stack[sp];
            match self.nodes[node_idx] {
                BvhNode::Leaf { aabb, start, count } => {
                    if aabb.hit(ro, inv_rd, t_max).is_none() {
                        continue;
                    }
                    for i in start..(start + count) {
                        if let Some(h) = self.prims[i].intersect(ro, rd, t_min, t_max) {
                            let op = mats[h.mat_idx].opacity;
                            if op >= 0.98 {
                                return 0.0;
                            }
                            trans *= 1.0 - op * 0.65;
                            if trans < 0.04 {
                                return 0.0;
                            }
                        }
                    }
                }
                BvhNode::Internal { aabb, left, right } => {
                    if aabb.hit(ro, inv_rd, t_max).is_none() {
                        continue;
                    }
                    stack[sp] = left;
                    stack[sp + 1] = right;
                    sp += 2;
                }
            }
        }
        trans
    }

    #[inline]
    fn node_aabb(&self, idx: usize) -> Aabb {
        match self.nodes[idx] {
            BvhNode::Leaf { aabb, .. } | BvhNode::Internal { aabb, .. } => aabb,
        }
    }
}

struct DirLight {
    dir: Vec3, // pointing TOWARD light
    color: Vec3,
    softness: f32,
}

struct PointLight {
    pos: Vec3,
    color: Vec3,
    radius: f32,
}

struct Camera {
    pos: Vec3,
    target: Vec3,
    up: Vec3,
    fov_deg: f32,
    ortho_scale: f32, // > 0 => orthographic/isometric projection!
    forward: Vec3,
    right: Vec3,
    cam_up: Vec3,
    half_h: f32,
}

impl Camera {
    fn build(pos: Vec3, target: Vec3, up: Vec3, fov_deg: f32, ortho_scale: f32) -> Self {
        let forward = target.sub(pos).norm();
        let right = forward.cross(up).norm();
        let cam_up = right.cross(forward).norm();
        let half_h = (fov_deg.to_radians() * 0.5).tan();
        Self {
            pos,
            target,
            up,
            fov_deg,
            ortho_scale,
            forward,
            right,
            cam_up,
            half_h,
        }
    }

    fn ray(&self, u: f32, v: f32, aspect: f32) -> (Vec3, Vec3) {
        // u, v in [-1, 1], +v is up
        if self.ortho_scale > 0.0 {
            let ro = self
                .pos
                .add(self.right.mul(u * self.ortho_scale * aspect))
                .add(self.cam_up.mul(v * self.ortho_scale));
            (ro, self.forward)
        } else {
            let rd = self
                .forward
                .add(self.right.mul(u * self.half_h * aspect))
                .add(self.cam_up.mul(v * self.half_h))
                .norm();
            (self.pos, rd)
        }
    }

    fn project(&self, p: Vec3, width: usize, height: usize) -> Option<(f32, f32, f32)> {
        let aspect = width as f32 / height as f32;
        let rel = p.sub(self.pos);
        let z = rel.dot(self.forward);
        if z <= 0.01 {
            return None;
        }
        let x = rel.dot(self.right);
        let y = rel.dot(self.cam_up);
        let (u, v) = if self.ortho_scale > 0.0 {
            (x / (self.ortho_scale * aspect), y / self.ortho_scale)
        } else {
            (x / (z * self.half_h * aspect), y / (z * self.half_h))
        };
        let px = (u * 0.5 + 0.5) * width as f32;
        let py = (0.5 - v * 0.5) * height as f32;
        Some((px, py, z))
    }
}

struct Anchor {
    id: String,
    label: String,
    sublabel: String,
    color_hex: String,
    pos: Vec3,
    side: String,
}

struct Scene {
    cam: Camera,
    bg_bottom: Vec3,
    bg_top: Vec3,
    fog_color: Vec3,
    fog_density: f32,
    ground_y: f32,
    ground_enabled: bool,
    dir_lights: Vec<DirLight>,
    point_lights: Vec<PointLight>,
    materials: Vec<Material>,
    bvh: Bvh,
    anchors: Vec<Anchor>,
}

// Fast deterministic PCG-style hash RNG
#[derive(Clone, Copy)]
struct Rng(u64);
impl Rng {
    fn new(seed: u64) -> Self {
        let mut r = Self(seed.wrapping_add(0x9E3779B97F4A7C15));
        r.next_u32();
        r
    }
    #[inline]
    fn next_u32(&mut self) -> u32 {
        let mut z = self.0;
        self.0 = z.wrapping_add(0x9E3779B97F4A7C15);
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
        ((z ^ (z >> 31)) >> 32) as u32
    }
    #[inline]
    fn next_f32(&mut self) -> f32 {
        (self.next_u32() >> 8) as f32 * (1.0 / 16777216.0)
    }
}

fn srgb_to_linear(c: f32) -> f32 {
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}

fn linear_to_srgb(c: f32) -> f32 {
    let c = c.clamp(0.0, 1.0);
    if c <= 0.0031308 {
        c * 12.92
    } else {
        1.055 * c.powf(1.0 / 2.4) - 0.055
    }
}

fn parse_rgb_linear(r: f32, g: f32, b: f32) -> Vec3 {
    Vec3::new(srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b))
}

fn basis_from_normal(n: Vec3) -> (Vec3, Vec3) {
    let up = if n.y.abs() < 0.99 {
        Vec3::new(0.0, 1.0, 0.0)
    } else {
        Vec3::new(1.0, 0.0, 0.0)
    };
    let t = up.cross(n).norm();
    let b = n.cross(t);
    (t, b)
}

fn sample_hemisphere(n: Vec3, rng: &mut Rng) -> Vec3 {
    let r1 = rng.next_f32();
    let r2 = rng.next_f32();
    let phi = 2.0 * PI * r1;
    let r = r2.sqrt();
    let x = r * phi.cos();
    let z = r * phi.sin();
    let y = (1.0 - r2).max(0.0).sqrt();
    let (t, b) = basis_from_normal(n);
    t.mul(x).add(b.mul(z)).add(n.mul(y)).norm()
}

fn jitter_dir(dir: Vec3, radius: f32, rng: &mut Rng) -> Vec3 {
    if radius <= 1e-5 {
        return dir;
    }
    let (t, b) = basis_from_normal(dir);
    let ang = 2.0 * PI * rng.next_f32();
    let rad = radius * rng.next_f32().sqrt();
    dir.add(t.mul(ang.cos() * rad))
        .add(b.mul(ang.sin() * rad))
        .norm()
}

fn background_color(scene: &Scene, rd: Vec3, screen_v: f32) -> Vec3 {
    let t = ((screen_v + 1.0) * 0.5).clamp(0.0, 1.0);
    let grad = scene.bg_bottom.lerp(scene.bg_top, t.powf(0.85));
    // Subtle warm-cyan atmospheric horizon band
    let horizon = (1.0 - (rd.y + 0.08).abs() * 3.2).clamp(0.0, 1.0).powi(2);
    grad.add(Vec3::new(0.018, 0.028, 0.036).mul(horizon))
}

fn eval_brdf(
    n: Vec3,
    v: Vec3,
    l: Vec3,
    albedo: Vec3,
    metallic: f32,
    roughness: f32,
) -> Vec3 {
    let ndotl = n.dot(l).max(0.0);
    if ndotl <= 0.0 {
        return Vec3::splat(0.0);
    }
    let ndotv = n.dot(v).max(1e-4);
    let h = v.add(l).norm();
    let ndoth = n.dot(h).max(0.0);
    let vdoth = v.dot(h).max(0.0);

    let f0 = Vec3::splat(0.04).lerp(albedo, metallic);
    let fresnel = f0.add(Vec3::splat(1.0).sub(f0).mul((1.0 - vdoth).powi(5)));

    let a = (roughness * roughness).max(0.02);
    let a2 = a * a;
    let denom = ndoth * ndoth * (a2 - 1.0) + 1.0;
    let d = a2 / (PI * denom * denom + 1e-6);

    let k = ((roughness + 1.0) * (roughness + 1.0)) / 8.0;
    let gv = ndotv / (ndotv * (1.0 - k) + k);
    let gl = ndotl / (ndotl * (1.0 - k) + k);
    let g = gv * gl;

    let spec = fresnel.mul((d * g) / (4.0 * ndotv * ndotl + 1e-4));
    let kd = Vec3::splat(1.0).sub(fresnel).mul(1.0 - metallic);
    let diff = kd.hadamard(albedo).mul(1.0 / PI);

    diff.add(spec).mul(ndotl)
}

fn trace_color(
    scene: &Scene,
    ro: Vec3,
    rd: Vec3,
    screen_v: f32,
    depth: u32,
    ao_samples: u32,
    rng: &mut Rng,
) -> Vec3 {
    let mut hit = scene.bvh.trace(ro, rd, 0.0015, 400.0);

    // Optional studio architectural floor plane
    let mut hit_ground = false;
    let mut ground_t = f32::INFINITY;
    if scene.ground_enabled && rd.y < -1e-5 {
        let t = (scene.ground_y - ro.y) / rd.y;
        if t > 0.0015 && t < 350.0 {
            let closer = match &hit {
                Some(h) => t < h.t,
                None => true,
            };
            if closer {
                hit_ground = true;
                ground_t = t;
                hit = None;
            }
        }
    }

    if hit_ground {
        let pos = ro.add(rd.mul(ground_t));
        let n = Vec3::new(0.0, 1.0, 0.0);
        let dist2 = pos.x * pos.x + pos.z * pos.z;
        let radial_fade = (-dist2 * 0.0011).exp();
        // Crisp etched architectural coordinate grid on floor
        let minor_x = (pos.x * 1.0).fract().abs();
        let minor_z = (pos.z * 1.0).fract().abs();
        let dx = minor_x.min(1.0 - minor_x);
        let dz = minor_z.min(1.0 - minor_z);
        let grid_minor = if dx < 0.018 || dz < 0.018 { 1.0 } else { 0.0 };

        let major_x = (pos.x * 0.25).fract().abs();
        let major_z = (pos.z * 0.25).fract().abs();
        let mx = major_x.min(1.0 - major_x);
        let mz = major_z.min(1.0 - major_z);
        let grid_major = if mx < 0.010 || mz < 0.010 { 1.0 } else { 0.0 };

        // Concentric radar rings around center
        let r_dist = dist2.sqrt();
        let ring = ((r_dist * 0.25).fract() - 0.5).abs();
        let ring_line = if ring > 0.491 && r_dist < 28.0 { 1.0 } else { 0.0 };

        let base_col = Vec3::new(0.018, 0.017, 0.0165);
        let grid_col = Vec3::new(0.065, 0.095, 0.135)
            .mul(grid_minor * 0.35 + grid_major * 0.9 + ring_line * 0.75)
            .mul(radial_fade);
        let albedo = base_col.add(grid_col);

        // Soft shadow + AO on ground
        let v = rd.mul(-1.0);
        let mut lit = albedo.mul(0.28);
        for dl in &scene.dir_lights {
            let ldir = jitter_dir(dl.dir, dl.softness, rng);
            let vis = scene.bvh.occluded(
                pos.add(n.mul(0.004)),
                ldir,
                0.002,
                200.0,
                &scene.materials,
            );
            if vis > 0.001 {
                lit = lit.add(
                    eval_brdf(n, v, ldir, albedo, 0.12, 0.42)
                        .hadamard(dl.color)
                        .mul(vis),
                );
            }
        }
        // Point light bounce on studio floor
        for pl in &scene.point_lights {
            let to_l = pl.pos.sub(pos);
            let d2 = to_l.len_sq();
            let d = d2.sqrt();
            if d > pl.radius * 4.5 {
                continue;
            }
            let ldir = to_l.mul(1.0 / d);
            let atten = 1.0 / (1.0 + d2 / (pl.radius * pl.radius));
            let vis = scene.bvh.occluded(
                pos.add(n.mul(0.004)),
                ldir,
                0.002,
                d - 0.05,
                &scene.materials,
            );
            if vis > 0.001 {
                lit = lit.add(
                    eval_brdf(n, v, ldir, albedo.add(Vec3::splat(0.03)), 0.18, 0.35)
                        .hadamard(pl.color)
                        .mul(atten * vis),
                );
            }
        }

        // Subtle satin floor reflection of the architecture above
        if depth < 1 && radial_fade > 0.08 {
            let refl = rd.sub(n.mul(2.0 * rd.dot(n))).norm();
            let rdir = jitter_dir(refl, 0.055, rng);
            if rdir.y > 0.005 {
                let rcol = trace_color(
                    scene,
                    pos.add(n.mul(0.004)),
                    rdir,
                    screen_v,
                    depth + 1,
                    2,
                    rng,
                );
                let fres = 0.05 + 0.22 * (1.0 - n.dot(v).max(0.0)).powi(4);
                lit = lit.add(rcol.mul(fres * radial_fade));
            }
        }

        // Blend seamlessly into studio backdrop fog
        let fog = 1.0 - (-ground_t * scene.fog_density * 1.35).exp();
        let bg = background_color(scene, rd, screen_v);
        return lit.lerp(bg, (fog + (1.0 - radial_fade) * 0.72).clamp(0.0, 1.0));
    }

    let Some(h) = hit else {
        return background_color(scene, rd, screen_v);
    };

    let mat = scene.materials[h.mat_idx];
    let mut n = h.normal;
    if n.dot(rd) > 0.0 {
        n = n.mul(-1.0);
    }
    let v = rd.mul(-1.0);
    let ndotv = n.dot(v).max(0.0);

    // Optional architectural top-surface grid etching
    let mut albedo = mat.albedo;
    let mut extra_emissive = Vec3::splat(0.0);
    if mat.grid_scale > 0.0 && h.is_top {
        let gx = (h.local_xz.0 * mat.grid_scale).fract().abs();
        let gz = (h.local_xz.1 * mat.grid_scale).fract().abs();
        let d = gx.min(1.0 - gx).min(gz.min(1.0 - gz));
        if d < 0.055 {
            albedo = albedo.lerp(mat.edge_color, 0.32);
            extra_emissive = extra_emissive.add(mat.edge_color.mul(0.06));
        }
    }

    // Crisp architectural edge highlight
    if mat.edge_strength > 0.0 && h.edge_factor > 0.01 {
        let ef = h.edge_factor * mat.edge_strength;
        albedo = albedo.lerp(mat.edge_color, (ef * 0.45).min(0.65));
        extra_emissive = extra_emissive.add(mat.edge_color.mul(ef * 0.36));
    }

    // Glass / translucent containment shells (shows ArtGod inside-out!)
    if mat.opacity < 0.99 && depth < 3 {
        let fresnel = (0.08 + 0.92 * (1.0 - ndotv).powi(3)).clamp(0.0, 1.0);
        let through = trace_color(
            scene,
            h.pos.add(rd.mul(0.005)),
            rd,
            screen_v,
            depth + 1,
            ao_samples.min(3),
            rng,
        );
        let refl_dir = rd.sub(n.mul(2.0 * rd.dot(n))).norm();
        let refl = if depth < 2 {
            trace_color(
                scene,
                h.pos.add(n.mul(0.005)),
                jitter_dir(refl_dir, mat.roughness * 0.12, rng),
                screen_v,
                depth + 1,
                1,
                rng,
            )
        } else {
            background_color(scene, refl_dir, screen_v)
        };
        let tint = Vec3::splat(1.0).lerp(albedo, mat.opacity * 0.72);
        let glass_body = through
            .hadamard(tint)
            .add(refl.mul(fresnel * 0.65))
            .add(mat.edge_color.mul(fresnel * 0.32))
            .add(mat.emission)
            .add(extra_emissive.mul(1.8));
        let fog = 1.0 - (-h.t * scene.fog_density).exp();
        return glass_body.lerp(scene.fog_color, fog.clamp(0.0, 0.75));
    }

    // Ambient occlusion (crevice depth)
    let mut ao = 1.0f32;
    if ao_samples > 0 && mat.emission.len_sq() < 0.25 {
        let mut unocc = 0.0f32;
        for _ in 0..ao_samples {
            let sdir = sample_hemisphere(n, rng);
            let vis = scene.bvh.occluded(
                h.pos.add(n.mul(0.004)),
                sdir,
                0.003,
                3.2,
                &scene.materials,
            );
            unocc += vis;
        }
        ao = 0.24 + 0.76 * (unocc / ao_samples as f32);
    }

    // Studio hemispherical ambient (warm zenith, cool steel nadir)
    let sky_t = (n.y * 0.5 + 0.5).clamp(0.0, 1.0);
    let hemi = Vec3::new(0.06, 0.085, 0.115).lerp(Vec3::new(0.16, 0.155, 0.15), sky_t);
    let mut col = mat
        .emission
        .add(extra_emissive)
        .add(albedo.hadamard(hemi).mul(ao * (1.0 - mat.metallic * 0.55)));

    // Direct studio lights
    for dl in &scene.dir_lights {
        let ndotl = n.dot(dl.dir);
        if ndotl <= 0.0 {
            continue;
        }
        let ldir = jitter_dir(dl.dir, dl.softness, rng);
        let vis = scene.bvh.occluded(
            h.pos.add(n.mul(0.004)),
            ldir,
            0.003,
            200.0,
            &scene.materials,
        );
        if vis > 0.001 {
            col = col.add(
                eval_brdf(n, v, ldir, albedo, mat.metallic, mat.roughness)
                    .hadamard(dl.color)
                    .mul(vis),
            );
        }
    }

    // Local colored emissive point lights (real colored bounce light from NATS/Vault/Core!)
    for pl in &scene.point_lights {
        let to_l = pl.pos.sub(h.pos);
        let d2 = to_l.len_sq();
        let d = d2.sqrt();
        if d < 0.01 || d > pl.radius * 4.2 {
            continue;
        }
        let ldir = to_l.mul(1.0 / d);
        if n.dot(ldir) <= 0.0 {
            continue;
        }
        let atten = 1.0 / (1.0 + d2 / (pl.radius * pl.radius));
        let vis = scene.bvh.occluded(
            h.pos.add(n.mul(0.004)),
            ldir,
            0.003,
            (d - 0.08).max(0.01),
            &scene.materials,
        );
        if vis > 0.001 {
            col = col.add(
                eval_brdf(n, v, ldir, albedo, mat.metallic, mat.roughness)
                    .hadamard(pl.color)
                    .mul(atten * vis),
            );
        }
    }

    // Glossy reflection bounce for metallic / polished anodized surfaces
    if depth < 1 && (mat.metallic > 0.35 || mat.roughness < 0.28) {
        let refl_dir = rd.sub(n.mul(2.0 * rd.dot(n))).norm();
        let rdir = jitter_dir(refl_dir, mat.roughness * 0.25, rng);
        if n.dot(rdir) > 0.0 {
            let rcol = trace_color(
                scene,
                h.pos.add(n.mul(0.004)),
                rdir,
                screen_v,
                depth + 1,
                1,
                rng,
            );
            let f0 = Vec3::splat(0.04).lerp(albedo, mat.metallic);
            let fres = f0.add(Vec3::splat(1.0).sub(f0).mul((1.0 - ndotv).powi(5)));
            let spec_weight = (1.0 - mat.roughness * 0.72).clamp(0.15, 0.85);
            col = col.add(rcol.hadamard(fres).mul(spec_weight * ao));
        }
    }

    // Subtle rim silhouette separation
    let rim = (1.0 - ndotv).powi(4);
    col = col.add(Vec3::new(0.06, 0.085, 0.11).mul(rim * ao * (0.3 + mat.metallic * 0.5)));

    // Atmospheric depth haze
    let fog = 1.0 - (-h.t * scene.fog_density).exp();
    col.lerp(scene.fog_color, fog.clamp(0.0, 0.72))
}

fn aces_tonemap(x: Vec3) -> Vec3 {
    let f = |v: f32| -> f32 {
        let a = 2.51;
        let b = 0.03;
        let c = 2.43;
        let d = 0.59;
        let e = 0.14;
        ((v * (a * v + b)) / (v * (c * v + d) + e)).clamp(0.0, 1.0)
    };
    Vec3::new(f(x.x), f(x.y), f(x.z))
}

fn apply_bloom(hdr: &mut [Vec3], w: usize, h: usize, threshold: f32, strength: f32) {
    // Downsample 2x for fast wide-radius silky architectural bloom
    let bw = (w / 2).max(1);
    let bh = (h / 2).max(1);
    let mut buf = vec![Vec3::splat(0.0); bw * bh];
    for y in 0..bh {
        for x in 0..bw {
            let mut sum = Vec3::splat(0.0);
            for dy in 0..2 {
                for dx in 0..2 {
                    let sy = (y * 2 + dy).min(h - 1);
                    let sx = (x * 2 + dx).min(w - 1);
                    let c = hdr[sy * w + sx];
                    let lum = c.x * 0.2126 + c.y * 0.7152 + c.z * 0.0722;
                    if lum > threshold {
                        let scale = (lum - threshold) / (lum + 1e-5);
                        sum = sum.add(c.mul(scale));
                    }
                }
            }
            buf[y * bw + x] = sum.mul(0.25);
        }
    }

    // Two-pass separable box/gaussian blur approximation (3 iterations = Gaussian!)
    let mut tmp = vec![Vec3::splat(0.0); bw * bh];
    for &radius in &[6i32, 12i32, 22i32] {
        // Horizontal
        for y in 0..bh {
            let row = y * bw;
            let mut acc = Vec3::splat(0.0);
            let mut cnt = 0.0f32;
            for x in 0..=(radius.min(bw as i32 - 1)) {
                acc = acc.add(buf[row + x as usize]);
                cnt += 1.0;
            }
            for x in 0..bw {
                tmp[row + x] = acc.mul(1.0 / cnt);
                let add_x = x as i32 + radius + 1;
                if add_x < bw as i32 {
                    acc = acc.add(buf[row + add_x as usize]);
                    cnt += 1.0;
                }
                let rem_x = x as i32 - radius;
                if rem_x >= 0 {
                    acc = acc.sub(buf[row + rem_x as usize]);
                    cnt -= 1.0;
                }
            }
        }
        // Vertical
        for x in 0..bw {
            let mut acc = Vec3::splat(0.0);
            let mut cnt = 0.0f32;
            for y in 0..=(radius.min(bh as i32 - 1)) {
                acc = acc.add(tmp[y as usize * bw + x]);
                cnt += 1.0;
            }
            for y in 0..bh {
                buf[y * bw + x] = acc.mul(1.0 / cnt);
                let add_y = y as i32 + radius + 1;
                if add_y < bh as i32 {
                    acc = acc.add(tmp[add_y as usize * bw + x]);
                    cnt += 1.0;
                }
                let rem_y = y as i32 - radius;
                if rem_y >= 0 {
                    acc = acc.sub(tmp[rem_y as usize * bw + x]);
                    cnt -= 1.0;
                }
            }
        }
    }

    // Bilinear upsample + additive blend
    for y in 0..h {
        let fy = (y as f32 + 0.5) * 0.5 - 0.5;
        let y0 = (fy.floor() as i32).clamp(0, bh as i32 - 1) as usize;
        let y1 = (y0 + 1).min(bh - 1);
        let ty = (fy - y0 as f32).clamp(0.0, 1.0);
        for x in 0..w {
            let fx = (x as f32 + 0.5) * 0.5 - 0.5;
            let x0 = (fx.floor() as i32).clamp(0, bw as i32 - 1) as usize;
            let x1 = (x0 + 1).min(bw - 1);
            let tx = (fx - x0 as f32).clamp(0.0, 1.0);
            let c00 = buf[y0 * bw + x0];
            let c10 = buf[y0 * bw + x1];
            let c01 = buf[y1 * bw + x0];
            let c11 = buf[y1 * bw + x1];
            let bcol = c00
                .lerp(c10, tx)
                .lerp(c01.lerp(c11, tx), ty);
            hdr[y * w + x] = hdr[y * w + x].add(bcol.mul(strength));
        }
    }
}

fn parse_f(toks: &[&str], i: usize) -> f32 {
    toks[i].parse::<f32>().expect("invalid float in scene file")
}

fn load_scene(path: &str) -> Scene {
    let file = File::open(path).expect("failed to open .artscene file");
    let reader = BufReader::new(file);

    let mut cam = Camera::build(
        Vec3::new(18.0, 15.0, 18.0),
        Vec3::new(0.0, 4.0, 0.0),
        Vec3::new(0.0, 1.0, 0.0),
        32.0,
        0.0,
    );
    let mut bg_bottom = parse_rgb_linear(0.11, 0.105, 0.102);
    let mut bg_top = parse_rgb_linear(0.16, 0.153, 0.149);
    let mut fog_color = parse_rgb_linear(0.13, 0.125, 0.122);
    let mut fog_density = 0.0085f32;
    let mut ground_y = -0.05f32;
    let mut ground_enabled = true;
    let mut dir_lights = Vec::new();
    let mut point_lights = Vec::new();
    let mut materials = Vec::new();
    let mut prims = Vec::new();
    let mut anchors = Vec::new();

    for line_res in reader.lines() {
        let line = line_res.expect("read line");
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("ANCHOR ") {
            // Format: ANCHOR id|label|sublabel|colorHex|side|x|y|z
            let parts: Vec<&str> = rest.split('|').collect();
            if parts.len() == 8 {
                anchors.push(Anchor {
                    id: parts[0].to_string(),
                    label: parts[1].to_string(),
                    sublabel: parts[2].to_string(),
                    color_hex: parts[3].to_string(),
                    side: parts[4].to_string(),
                    pos: Vec3::new(
                        parts[5].parse().unwrap_or(0.0),
                        parts[6].parse().unwrap_or(0.0),
                        parts[7].parse().unwrap_or(0.0),
                    ),
                });
            }
            continue;
        }
        let toks: Vec<&str> = trimmed.split_whitespace().collect();
        match toks[0] {
            "CAM" => {
                // CAM px py pz tx ty tz fov orthoScale
                cam = Camera::build(
                    Vec3::new(parse_f(&toks, 1), parse_f(&toks, 2), parse_f(&toks, 3)),
                    Vec3::new(parse_f(&toks, 4), parse_f(&toks, 5), parse_f(&toks, 6)),
                    Vec3::new(0.0, 1.0, 0.0),
                    parse_f(&toks, 7),
                    parse_f(&toks, 8),
                );
            }
            "BG" => {
                // BG br bg bb tr tg tb fr fg fb fogDensity groundY groundEnabled
                bg_bottom = parse_rgb_linear(parse_f(&toks, 1), parse_f(&toks, 2), parse_f(&toks, 3));
                bg_top = parse_rgb_linear(parse_f(&toks, 4), parse_f(&toks, 5), parse_f(&toks, 6));
                fog_color = parse_rgb_linear(parse_f(&toks, 7), parse_f(&toks, 8), parse_f(&toks, 9));
                fog_density = parse_f(&toks, 10);
                ground_y = parse_f(&toks, 11);
                ground_enabled = parse_f(&toks, 12) > 0.5;
            }
            "DLIGHT" => {
                // DLIGHT dx dy dz r g b intensity softness
                let dir = Vec3::new(parse_f(&toks, 1), parse_f(&toks, 2), parse_f(&toks, 3)).norm();
                let col = parse_rgb_linear(parse_f(&toks, 4), parse_f(&toks, 5), parse_f(&toks, 6))
                    .mul(parse_f(&toks, 7));
                dir_lights.push(DirLight {
                    dir,
                    color: col,
                    softness: parse_f(&toks, 8),
                });
            }
            "PLIGHT" => {
                // PLIGHT px py pz r g b intensity radius
                let pos = Vec3::new(parse_f(&toks, 1), parse_f(&toks, 2), parse_f(&toks, 3));
                let col = parse_rgb_linear(parse_f(&toks, 4), parse_f(&toks, 5), parse_f(&toks, 6))
                    .mul(parse_f(&toks, 7));
                point_lights.push(PointLight {
                    pos,
                    color: col,
                    radius: parse_f(&toks, 8),
                });
            }
            "MAT" => {
                // MAT ar ag ab er eg eb emul met rough opacity edger edgeg edgeb edgeStr gridScale
                let albedo = parse_rgb_linear(parse_f(&toks, 1), parse_f(&toks, 2), parse_f(&toks, 3));
                let emul = parse_f(&toks, 7);
                let emission = parse_rgb_linear(parse_f(&toks, 4), parse_f(&toks, 5), parse_f(&toks, 6))
                    .mul(emul);
                let edge_color = parse_rgb_linear(parse_f(&toks, 11), parse_f(&toks, 12), parse_f(&toks, 13));
                materials.push(Material {
                    albedo,
                    emission,
                    metallic: parse_f(&toks, 8),
                    roughness: parse_f(&toks, 9),
                    opacity: parse_f(&toks, 10),
                    edge_color,
                    edge_strength: parse_f(&toks, 14),
                    grid_scale: parse_f(&toks, 15),
                });
            }
            "BOX" => {
                // BOX mat cx cy cz hx hy hz rotYDeg
                let mat_idx: usize = toks[1].parse().unwrap();
                let rot = parse_f(&toks, 8).to_radians();
                let shape = Shape::Box {
                    center: Vec3::new(parse_f(&toks, 2), parse_f(&toks, 3), parse_f(&toks, 4)),
                    half: Vec3::new(parse_f(&toks, 5), parse_f(&toks, 6), parse_f(&toks, 7)),
                    cos_y: rot.cos(),
                    sin_y: rot.sin(),
                };
                prims.push(Prim {
                    aabb: Prim::compute_aabb(&shape),
                    shape,
                    mat_idx,
                });
            }
            "HEX" => {
                // HEX mat cx cy cz radius halfH rotYDeg
                let mat_idx: usize = toks[1].parse().unwrap();
                let rot = parse_f(&toks, 7).to_radians();
                let shape = Shape::Hex {
                    center: Vec3::new(parse_f(&toks, 2), parse_f(&toks, 3), parse_f(&toks, 4)),
                    radius: parse_f(&toks, 5),
                    half_h: parse_f(&toks, 6),
                    cos_y: rot.cos(),
                    sin_y: rot.sin(),
                };
                prims.push(Prim {
                    aabb: Prim::compute_aabb(&shape),
                    shape,
                    mat_idx,
                });
            }
            "CYL" => {
                // CYL mat cx cy cz radius halfH
                let mat_idx: usize = toks[1].parse().unwrap();
                let shape = Shape::Cyl {
                    center: Vec3::new(parse_f(&toks, 2), parse_f(&toks, 3), parse_f(&toks, 4)),
                    radius: parse_f(&toks, 5),
                    half_h: parse_f(&toks, 6),
                };
                prims.push(Prim {
                    aabb: Prim::compute_aabb(&shape),
                    shape,
                    mat_idx,
                });
            }
            "TUBE" => {
                // TUBE mat ax ay az bx by bz radius
                let mat_idx: usize = toks[1].parse().unwrap();
                let shape = Shape::Tube {
                    a: Vec3::new(parse_f(&toks, 2), parse_f(&toks, 3), parse_f(&toks, 4)),
                    b: Vec3::new(parse_f(&toks, 5), parse_f(&toks, 6), parse_f(&toks, 7)),
                    radius: parse_f(&toks, 8),
                };
                prims.push(Prim {
                    aabb: Prim::compute_aabb(&shape),
                    shape,
                    mat_idx,
                });
            }
            "SPHERE" => {
                // SPHERE mat cx cy cz radius
                let mat_idx: usize = toks[1].parse().unwrap();
                let shape = Shape::Sphere {
                    center: Vec3::new(parse_f(&toks, 2), parse_f(&toks, 3), parse_f(&toks, 4)),
                    radius: parse_f(&toks, 5),
                };
                prims.push(Prim {
                    aabb: Prim::compute_aabb(&shape),
                    shape,
                    mat_idx,
                });
            }
            _ => {}
        }
    }

    let bvh = Bvh::build(prims);
    Scene {
        cam,
        bg_bottom,
        bg_top,
        fog_color,
        fog_density,
        ground_y,
        ground_enabled,
        dir_lights,
        point_lights,
        materials,
        bvh,
        anchors,
    }
}

fn escape_json(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 3 {
        eprintln!(
            "Usage: {} <scene.artscene> <out.ppm> [--width W] [--height H] [--spp N] [--ao N] [--project out.json]",
            args[0]
        );
        std::process::exit(1);
    }
    let scene_path = &args[1];
    let out_path = &args[2];
    let mut width = 1600usize;
    let mut height = 1000usize;
    let mut spp = 4u32;
    let mut ao_samples = 6u32;
    let mut project_path: Option<String> = None;

    let mut i = 3;
    while i < args.len() {
        match args[i].as_str() {
            "--width" => {
                width = args[i + 1].parse().unwrap();
                i += 2;
            }
            "--height" => {
                height = args[i + 1].parse().unwrap();
                i += 2;
            }
            "--spp" => {
                spp = args[i + 1].parse().unwrap();
                i += 2;
            }
            "--ao" => {
                ao_samples = args[i + 1].parse().unwrap();
                i += 2;
            }
            "--project" => {
                project_path = Some(args[i + 1].clone());
                i += 2;
            }
            _ => {
                i += 1;
            }
        }
    }

    let t0 = Instant::now();
    let scene = Arc::new(load_scene(scene_path));
    let n_prims = scene.bvh.prims.len();

    // Export 2D projected anchor points if requested
    if let Some(pp) = project_path {
        let mut f = BufWriter::new(File::create(&pp).expect("create project json"));
        writeln!(f, "{{").unwrap();
        writeln!(f, "  \"width\": {},", width).unwrap();
        writeln!(f, "  \"height\": {},", height).unwrap();
        writeln!(f, "  \"anchors\": [").unwrap();
        for (idx, a) in scene.anchors.iter().enumerate() {
            let (px, py, z) = scene
                .cam
                .project(a.pos, width, height)
                .unwrap_or((-100.0, -100.0, 0.0));
            let comma = if idx + 1 < scene.anchors.len() { "," } else { "" };
            writeln!(
                f,
                "    {{\"id\":\"{}\",\"label\":\"{}\",\"sublabel\":\"{}\",\"color\":\"{}\",\"side\":\"{}\",\"x\":{:.2},\"y\":{:.2},\"z\":{:.2}}}{}",
                escape_json(&a.id),
                escape_json(&a.label),
                escape_json(&a.sublabel),
                escape_json(&a.color_hex),
                escape_json(&a.side),
                px,
                py,
                z,
                comma
            )
            .unwrap();
        }
        writeln!(f, "  ]").unwrap();
        writeln!(f, "}}").unwrap();
    }

    let threads = thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    let aspect = width as f32 / height as f32;
    let rows_per_chunk = (height + threads - 1) / threads;

    let mut handles = Vec::with_capacity(threads);
    for tid in 0..threads {
        let y_start = tid * rows_per_chunk;
        let y_end = ((tid + 1) * rows_per_chunk).min(height);
        if y_start >= y_end {
            continue;
        }
        let sc = Arc::clone(&scene);
        handles.push(thread::spawn(move || {
            let mut chunk = vec![Vec3::splat(0.0); (y_end - y_start) * width];
            let spp_side = (spp as f32).sqrt().ceil() as u32;
            let inv_spp = 1.0 / (spp_side * spp_side) as f32;
            for y in y_start..y_end {
                for x in 0..width {
                    let mut rng = Rng::new(
                        (y as u64).wrapping_mul(1973)
                            ^ (x as u64).wrapping_mul(9277)
                            ^ 0xA176_0D5E,
                    );
                    let mut acc = Vec3::splat(0.0);
                    for sy in 0..spp_side {
                        for sx in 0..spp_side {
                            let jx = (sx as f32 + rng.next_f32()) / spp_side as f32;
                            let jy = (sy as f32 + rng.next_f32()) / spp_side as f32;
                            let u = ((x as f32 + jx) / width as f32) * 2.0 - 1.0;
                            let v = 1.0 - ((y as f32 + jy) / height as f32) * 2.0;
                            let (ro, rd) = sc.cam.ray(u, v, aspect);
                            acc = acc.add(trace_color(&sc, ro, rd, v, 0, ao_samples, &mut rng));
                        }
                    }
                    chunk[(y - y_start) * width + x] = acc.mul(inv_spp);
                }
            }
            (y_start, chunk)
        }));
    }

    let mut hdr = vec![Vec3::splat(0.0); width * height];
    for h in handles {
        let (y_start, chunk) = h.join().unwrap();
        let offset = y_start * width;
        hdr[offset..offset + chunk.len()].copy_from_slice(&chunk);
    }

    // Silky HDR Bloom
    apply_bloom(&mut hdr, width, height, 0.82, 0.42);

    // Tone map, subtle vignette, sRGB encode, write binary PPM
    let mut out = BufWriter::new(File::create(out_path).expect("create output ppm"));
    writeln!(out, "P6\n{} {}\n255", width, height).unwrap();
    let mut bytes = Vec::with_capacity(width * height * 3);
    let mut dither_rng = Rng::new(42710);
    for y in 0..height {
        let ny = (y as f32 / height as f32) * 2.0 - 1.0;
        for x in 0..width {
            let nx = (x as f32 / width as f32) * 2.0 - 1.0;
            let vig = (1.0 - (nx * nx * 0.16 + ny * ny * 0.22)).clamp(0.68, 1.0);
            let mapped = aces_tonemap(hdr[y * width + x].mul(1.18 * vig));
            let d = (dither_rng.next_f32() - 0.5) / 255.0;
            bytes.push(((linear_to_srgb(mapped.x) + d).clamp(0.0, 1.0) * 255.0) as u8);
            bytes.push(((linear_to_srgb(mapped.y) + d).clamp(0.0, 1.0) * 255.0) as u8);
            bytes.push(((linear_to_srgb(mapped.z) + d).clamp(0.0, 1.0) * 255.0) as u8);
        }
    }
    out.write_all(&bytes).unwrap();
    out.flush().unwrap();

    eprintln!(
        "Rendered {}x{} ({} prims, {} threads, spp={}, ao={}) in {:.2}s -> {}",
        width,
        height,
        n_prims,
        threads,
        spp,
        ao_samples,
        t0.elapsed().as_secs_f32(),
        out_path
    );
}
