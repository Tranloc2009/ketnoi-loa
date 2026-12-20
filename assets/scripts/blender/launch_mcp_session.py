"""Auto-enable MCP for Blender addon and start its local TCP server on startup."""
import bpy
import addon_utils


def _start_mcp_deferred():
    try:
        # Ensure blender_mcp addon is enabled
        loaded_default, loaded_state = addon_utils.check("blender_mcp")
        if not loaded_state:
            bpy.ops.preferences.addon_enable(module="blender_mcp")
            print("[SYNCBEAT] Enabled blender_mcp addon.")
        # Start MCP server on localhost:9876 (never exposed externally)
        if hasattr(bpy.ops, "blendermcp") and hasattr(bpy.ops.blendermcp, "start_server"):
            scene = bpy.context.scene
            if not getattr(scene, "blendermcp_server_running", False):
                res = bpy.ops.blendermcp.start_server()
                print(f"[SYNCBEAT] blendermcp.start_server() -> {res}")
            else:
                print("[SYNCBEAT] blendermcp server already running.")
        # Set 3D viewport to Material Preview so the user can watch modeling live
        for window in bpy.context.window_manager.windows:
            for area in window.screen.areas:
                if area.type == "VIEW_3D":
                    for space in area.spaces:
                        if space.type == "VIEW_3D":
                            space.shading.type = "MATERIAL"
                            space.shading.use_scene_lights = True
                            space.shading.use_scene_world = False
                            space.clip_start = 0.005
                            space.clip_end = 100.0
    except Exception as exc:
        print(f"[SYNCBEAT] MCP auto-start error: {exc}")
    return None  # run once


bpy.app.timers.register(_start_mcp_deferred, first_interval=1.2)
print("[SYNCBEAT] Registered deferred MCP auto-start timer.")
