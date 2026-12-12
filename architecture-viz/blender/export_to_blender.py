#!/usr/bin/env python3
"""
Blender 4.x Cycles OptiX Scene Builder & Renderer for ArtGod 3D Architecture.

Reads any canonical scene JSON produced by architecture-viz/scripts/build-scenes.mjs
(e.g., architecture-viz/data/scene-citadel.json) and constructs native beveled
Blender geometry, Principled BSDF / Glass / Emission materials, world volumetrics,
compositor Glare/Bloom, and NVIDIA OptiX GPU Cycles settings (ideal for RTX 2080 Super
on dual-boot Windows).

Usage (headless 4K GPU render):
    blender --background --python architecture-viz/blender/export_to_blender.py -- \
        --scene architecture-viz/data/scene-citadel.json \
        --out artgod-citadel-4k.png \
        --width 3840 --height 2160 --samples 256 --device OPTIX

Usage (save .blend file to inspect and animate interactively in Blender GUI):
    blender --background --python architecture-viz/blender/export_to_blender.py -- \
        --scene architecture-viz/data/scene-citadel.json \
        --save-blend artgod-citadel.blend
"""

import argparse
import json
import math
import os
import sys

import bpy
from mathutils import Euler, Matrix, Vector


def parse_args():
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    parser = argparse.ArgumentParser(description="Build ArtGod 3D Architecture in Blender")
    parser.add_argument(
        "--scene",
        default="architecture-viz/data/scene-citadel.json",
        help="Path to scene-*.json",
    )
    parser.add_argument("--out", default="", help="Optional PNG render output path")
    parser.add_argument("--save-blend", default="", help="Optional .blend output path")
    parser.add_argument("--width", type=int, default=3840)
    parser.add_argument("--height", type=int, default=2400)
    parser.add_argument("--samples", type=int, default=256)
    parser.add_argument(
        "--device",
        choices=["OPTIX", "CUDA", "CPU"],
        default="OPTIX",
        help="Cycles compute device (OPTIX recommended for RTX 2080 Super)",
    )
    parser.add_argument(
        "--volumetric",
        action="store_true",
        help="Enable subtle world volumetric scatter for atmospheric light shafts",
    )
    return parser.parse_args(argv)


def to_blender_vec(v):
    # Our scene JSON is Y-up right-handed: (x, y, z) -> Blender Z-up: (x, -z, y)
    return Vector((float(v[0]), -float(v[2]), float(v[1])))


def srgb_to_lin(c):
    if c <= 0.04045:
        return c / 12.92
    return ((c + 0.055) / 1.055) ** 2.4


def rgb_lin(rgb):
    return (srgb_to_lin(rgb[0]), srgb_to_lin(rgb[1]), srgb_to_lin(rgb[2]), 1.0)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def setup_cycles(args):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = args.samples
    scene.cycles.use_adaptive_sampling = True
    scene.cycles.adaptive_threshold = 0.015
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 8
    scene.cycles.diffuse_bounces = 4
    scene.cycles.glossy_bounces = 4
    scene.cycles.transmission_bounces = 6
    scene.cycles.transparent_max_bounces = 8
    scene.render.resolution_x = args.width
    scene.render.resolution_y = args.height
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_depth = "16"

    # AgX / Filmic tone mapping
    try:
        scene.view_settings.view_transform = "AgX"
        scene.view_settings.look = "AgX - Medium High Contrast"
    except Exception:
        scene.view_settings.view_transform = "Filmic"
        scene.view_settings.look = "High Contrast"
    scene.view_settings.exposure = 0.25

    if args.device in ("OPTIX", "CUDA"):
        try:
            prefs = bpy.context.preferences.addons["cycles"].preferences
            prefs.compute_device_type = args.device
            prefs.get_devices()
            gpu_found = False
            for d in prefs.devices:
                if d.type == args.device:
                    d.use = True
                    gpu_found = True
                else:
                    d.use = False
            if gpu_found:
                scene.cycles.device = "GPU"
                scene.cycles.denoiser = "OPTIX" if args.device == "OPTIX" else "OPENIMAGEDENOISE"
                print(f"[ArtGod Blender] Enabled Cycles GPU ({args.device})")
            else:
                scene.cycles.device = "CPU"
                print(f"[ArtGod Blender] No {args.device} device found; falling back to CPU")
        except Exception as exc:
            scene.cycles.device = "CPU"
            print(f"[ArtGod Blender] GPU config fallback to CPU: {exc}")
    else:
        scene.cycles.device = "CPU"


def setup_world_and_compositor(data, volumetric=False):
    scene = bpy.context.scene
    world = bpy.data.worlds.new("ArtGodWorld")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Color"].default_value = rgb_lin(data["bg"]["bottom"])
    bg.inputs["Strength"].default_value = 0.55
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])

    if volumetric:
        vol = nt.nodes.new("ShaderNodeVolumeScatter")
        vol.inputs["Color"].default_value = rgb_lin(data["bg"]["fog"])
        vol.inputs["Density"].default_value = 0.008
        vol.inputs["Anisotropy"].default_value = 0.55
        nt.links.new(vol.outputs["Volume"], out.inputs["Volume"])

    # Compositor Glare (Fog Glow) for silky HDR bloom on emissive conduits
    scene.use_nodes = True
    cnt = scene.node_tree
    cnt.nodes.clear()
    rl = cnt.nodes.new("CompositorNodeRLayers")
    glare = cnt.nodes.new("CompositorNodeGlare")
    glare.glare_type = "FOG_GLOW"
    glare.quality = "HIGH"
    glare.threshold = 0.9
    glare.size = 7
    glare.mix = 0.0
    comp = cnt.nodes.new("CompositorNodeComposite")
    cnt.links.new(rl.outputs["Image"], glare.inputs["Image"])
    cnt.links.new(glare.outputs["Image"], comp.inputs["Image"])


def build_materials(data):
    bl_mats = []
    for m in data["materials"]:
        mat = bpy.data.materials.new(name=f"ArtGod_{m['name']}")
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()

        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

        albedo = rgb_lin(m["albedo"])
        edge_col = rgb_lin(m["edgeColor"])
        bsdf.inputs["Base Color"].default_value = albedo
        bsdf.inputs["Metallic"].default_value = float(m["metallic"])
        bsdf.inputs["Roughness"].default_value = float(m["roughness"])

        # Subtle bevel shader for crisp machined architectural edge highlights
        bevel = nt.nodes.new("ShaderNodeBevel")
        bevel.samples = 4
        bevel.inputs["Radius"].default_value = 0.025
        nt.links.new(bevel.outputs["Normal"], bsdf.inputs["Normal"])

        em_str = float(m.get("emissionStrength", 0.0))
        if em_str > 0.01:
            bsdf.inputs["Emission Color"].default_value = rgb_lin(m["emission"])
            bsdf.inputs["Emission Strength"].default_value = em_str * 2.2

        opacity = float(m.get("opacity", 1.0))
        if opacity < 0.99:
            # Architectural Fresnel glass shell
            bsdf.inputs["Transmission Weight"].default_value = 0.88
            bsdf.inputs["IOR"].default_value = 1.48
            bsdf.inputs["Roughness"].default_value = max(0.04, float(m["roughness"]))
            bsdf.inputs["Alpha"].default_value = max(0.28, opacity + 0.12)
            # Subtle Fresnel edge tint
            lw = nt.nodes.new("ShaderNodeLayerWeight")
            lw.inputs["Blend"].default_value = 0.35
            mix_em = nt.nodes.new("ShaderNodeMix")
            mix_em.data_type = "RGBA"
            mix_em.inputs[6].default_value = (0, 0, 0, 1)
            mix_em.inputs[7].default_value = edge_col
            nt.links.new(lw.outputs["Facing"], mix_em.inputs[0])
            nt.links.new(mix_em.outputs[2], bsdf.inputs["Emission Color"])
            bsdf.inputs["Emission Strength"].default_value = 0.55

        bl_mats.append(mat)
    return bl_mats


def add_ground(data):
    if not data["bg"].get("groundEnabled", True):
        return
    bpy.ops.mesh.primitive_plane_add(
        size=120.0, location=(0.0, 0.0, float(data["bg"].get("groundY", 0.0)))
    )
    plane = bpy.context.active_object
    plane.name = "ArtGod_StudioFloor"
    mat = bpy.data.materials.new("ArtGod_Floor")
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = rgb_lin([0.08, 0.075, 0.073])
    bsdf.inputs["Metallic"].default_value = 0.15
    bsdf.inputs["Roughness"].default_value = 0.32
    plane.data.materials.append(mat)


def add_lights(data):
    for i, dl in enumerate(data["dirLights"]):
        ld = bpy.data.lights.new(name=f"DirLight_{i}", type="SUN")
        ld.color = rgb_lin(dl["color"])[:3]
        ld.energy = float(dl["intensity"]) * 1.45
        ld.angle = math.radians(max(1.0, float(dl.get("softness", 0.04)) * 90.0))
        obj = bpy.data.objects.new(name=ld.name, object_data=ld)
        bpy.context.collection.objects.link(obj)
        # Dir in JSON points TOWARD light; Blender sun shines along -Z
        to_light = to_blender_vec(dl["dir"]).normalized()
        obj.rotation_euler = (-to_light).to_track_quat("-Z", "Y").to_euler()

    for i, pl in enumerate(data["pointLights"]):
        ld = bpy.data.lights.new(name=f"PointLight_{i}", type="POINT")
        ld.color = rgb_lin(pl["color"])[:3]
        ld.energy = float(pl["intensity"]) * 185.0
        ld.shadow_soft_size = float(pl.get("radius", 4.0)) * 0.18
        obj = bpy.data.objects.new(name=ld.name, object_data=ld)
        obj.location = to_blender_vec(pl["pos"])
        bpy.context.collection.objects.link(obj)


def add_camera(data):
    cam_data = bpy.data.cameras.new("ArtGodCamera")
    cam_obj = bpy.data.objects.new("ArtGodCamera", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    bpy.context.scene.camera = cam_obj

    pos = to_blender_vec(data["camera"]["pos"])
    target = to_blender_vec(data["camera"]["target"])
    cam_obj.location = pos
    direction = (target - pos).normalized()
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

    cam_data.lens_unit = "FOV"
    cam_data.sensor_fit = "VERTICAL"
    cam_data.angle = math.radians(float(data["camera"]["fov"]))
    cam_data.clip_start = 0.1
    cam_data.clip_end = 500.0
    # Subtle cinema depth of field focused on the target core
    cam_data.dof.use_dof = True
    cam_data.dof.focus_distance = (target - pos).length
    cam_data.dof.aperture_fstop = 8.0


def build_geometry(data, bl_mats):
    col = bpy.data.collections.new("ArtGod_Architecture")
    bpy.context.scene.collection.children.link(col)

    for idx, p in enumerate(data["prims"]):
        t = p["type"]
        mat = bl_mats[p["mat"]]
        tag = p.get("tag") or t

        if t == "box":
            bpy.ops.mesh.primitive_cube_add(size=2.0, location=to_blender_vec(p["c"]))
            obj = bpy.context.active_object
            hx, hy, hz = p["h"]
            obj.scale = (hx, hz, hy)
            obj.rotation_euler = Euler((0.0, 0.0, math.radians(-float(p.get("rotY", 0.0)))), "XYZ")
            bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
            bev = obj.modifiers.new("Bevel", "BEVEL")
            bev.width = min(hx, hy, hz) * 0.08
            bev.segments = 2

        elif t == "hex":
            bpy.ops.mesh.primitive_cylinder_add(
                vertices=6,
                radius=float(p["r"]),
                depth=float(p["hh"]) * 2.0,
                location=to_blender_vec(p["c"]),
            )
            obj = bpy.context.active_object
            # Align hex faces with our analytic prism convention
            obj.rotation_euler = Euler(
                (0.0, 0.0, math.radians(-float(p.get("rotY", 0.0)) + 30.0)), "XYZ"
            )
            bev = obj.modifiers.new("Bevel", "BEVEL")
            bev.width = min(float(p["r"]), float(p["hh"])) * 0.06
            bev.segments = 2

        elif t == "cyl":
            bpy.ops.mesh.primitive_cylinder_add(
                vertices=32,
                radius=float(p["r"]),
                depth=float(p["hh"]) * 2.0,
                location=to_blender_vec(p["c"]),
            )
            obj = bpy.context.active_object

        elif t == "tube":
            a = to_blender_vec(p["a"])
            b = to_blender_vec(p["b"])
            diff = b - a
            length = diff.length
            if length < 1e-5:
                continue
            mid = (a + b) * 0.5
            bpy.ops.mesh.primitive_cylinder_add(
                vertices=16, radius=float(p["r"]), depth=length, location=mid
            )
            obj = bpy.context.active_object
            obj.rotation_euler = diff.normalized().to_track_quat("Z", "Y").to_euler()

        elif t == "sphere":
            bpy.ops.mesh.primitive_uv_sphere_add(
                segments=24, ring_count=16, radius=float(p["r"]), location=to_blender_vec(p["c"])
            )
            obj = bpy.context.active_object
        else:
            continue

        obj.name = f"{tag}_{idx:04d}"
        obj.data.materials.append(mat)
        # Move into dedicated architecture collection
        for c in list(obj.users_collection):
            c.objects.unlink(obj)
        col.objects.link(obj)


def main():
    args = parse_args()
    with open(args.scene, "r", encoding="utf-8") as fh:
        data = json.load(fh)

    clear_scene()
    setup_cycles(args)
    setup_world_and_compositor(data, volumetric=args.volumetric)
    bl_mats = build_materials(data)
    add_ground(data)
    add_lights(data)
    add_camera(data)
    build_geometry(data, bl_mats)

    if args.save_blend:
        out_blend = os.path.abspath(args.save_blend)
        bpy.ops.wm.save_as_mainfile(filepath=out_blend)
        print(f"[ArtGod Blender] Saved .blend -> {out_blend}")

    if args.out:
        out_png = os.path.abspath(args.out)
        bpy.context.scene.render.filepath = out_png
        bpy.ops.render.render(write_still=True)
        print(f"[ArtGod Blender] Rendered GPU Cycles image -> {out_png}")


if __name__ == "__main__":
    main()
