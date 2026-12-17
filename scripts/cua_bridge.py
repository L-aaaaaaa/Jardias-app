"""Windows CUA 边车：逐行 JSON 请求/响应。

不依赖网络；用 uiautomation + pyautogui + Pillow。
"""

import ctypes
import json
import os
import sys

sys.stdout.reconfigure(encoding="utf-8")

import pyautogui
import uiautomation as auto
from PIL import ImageGrab

DEFAULT_MAX_ELEMENTS = 800
DEFAULT_MAX_DEPTH = 15
MAX_ELEMENTS_LIMIT = 5000
MAX_DEPTH_LIMIT = 100

# 最近一次 ax 读取的结果；click_element/type_element 只认这里面的元素 id。
SNAPSHOT = {"sequence": 0, "handle": None, "elements": {}}


def int_or_default(value, default):
    if value is None or value == "":
        return default
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def rect_to_bounds(rect):
    if rect is None:
        return None
    left = int(rect.left)
    top = int(rect.top)
    right = int(rect.right)
    bottom = int(rect.bottom)
    return {"x": left, "y": top, "width": max(0, right - left), "height": max(0, bottom - top)}


def window_bounds(handle):
    if not handle:
        return None
    try:
        return rect_to_bounds(auto.GetWindowRect(handle))
    except Exception:
        return None


def window_title_of(handle, control=None):
    if control is not None:
        try:
            if control.Name:
                return control.Name
        except Exception:
            pass
    if not handle:
        return ""
    try:
        title = auto.GetWindowText(handle) or ""
    except Exception:
        title = ""
    if not title:
        try:
            fallback = auto.ControlFromHandle(handle)
            title = (fallback.Name if fallback else "") or ""
        except Exception:
            title = ""
    return title


def resolve_window(params, require_visible=True):
    """按 handle 或标题片段找顶层窗口；返回 (control, handle, error)。"""
    handle_param = params.get("handle")
    title_param = params.get("window")
    title = title_param.strip() if isinstance(title_param, str) else ""
    handle = None
    control = None
    if handle_param not in (None, ""):
        try:
            handle = int(handle_param)
        except (TypeError, ValueError):
            return None, None, {"ok": False, "error": f"无效的窗口句柄: {handle_param}"}
        if handle <= 0:
            return None, None, {"ok": False, "error": f"无效的窗口句柄: {handle_param}"}
        try:
            control = auto.ControlFromHandle(handle)
        except Exception as error:
            return None, None, {"ok": False, "error": f"无法读取窗口 {handle}: {error}"}
        if control is None:
            return None, None, {"ok": False, "error": f"窗口不存在: {handle}"}
    elif title:
        try:
            candidates = auto.GetRootControl().GetChildren()
        except Exception as error:
            return None, None, {"ok": False, "error": f"无法枚举窗口: {error}"}
        for candidate in candidates:
            try:
                name = candidate.Name or ""
                candidate_handle = int(candidate.NativeWindowHandle or 0)
            except Exception:
                continue
            if candidate_handle > 0 and title.lower() in name.lower():
                control = candidate
                handle = candidate_handle
                break
        if control is None:
            return None, None, {"ok": False, "error": f"未找到窗口: {title}"}
    else:
        return None, None, {"ok": False, "error": "需要 window（标题片段）或 handle（窗口句柄）"}

    current_title = window_title_of(handle, control)
    if title and title.lower() not in current_title.lower():
        return None, None, {"ok": False, "error": f"窗口 {handle} 的标题与片段不匹配: {title}"}
    if auto.IsIconic(handle):
        return None, None, {"ok": False, "error": f"窗口已最小化，请先恢复: {current_title}"}
    if require_visible and not auto.IsWindowVisible(handle):
        return None, None, {"ok": False, "error": f"窗口不可见: {current_title}"}
    return control, handle, None


def bounds_of(control):
    try:
        return rect_to_bounds(control.BoundingRectangle)
    except Exception:
        return None


def describe_control(control):
    """读一个 UIA 元素；元素在读取过程中消失时返回 None。"""
    try:
        runtime_id = control.GetRuntimeId()
    except Exception:
        runtime_id = ()
    try:
        name = control.Name or ""
        control_type = control.ControlTypeName or ""
        automation_id = control.AutomationId or ""
        bounds = bounds_of(control)
        is_enabled = bool(control.IsEnabled)
        focusable = bool(control.IsKeyboardFocusable)
    except Exception:
        return None
    if bounds is None:
        return None
    return {
        "runtimeId": "/".join(str(part) for part in runtime_id) if runtime_id else "",
        "name": name,
        "controlType": control_type,
        "automationId": automation_id,
        "bounds": bounds,
        "isEnabled": is_enabled,
        "focusable": focusable,
    }


def get_pattern(control, pattern_id):
    try:
        return control.GetPattern(pattern_id)
    except Exception:
        return None


def foreground_handle():
    try:
        return int(auto.GetForegroundWindow() or 0)
    except Exception:
        return 0


def foreground_refusal(params):
    """click 可选的期望前台窗口检查；通过返回 None。"""
    expected_handle = params.get("expect_handle")
    expected_title = params.get("expect_window")
    if expected_title is None:
        expected_title = params.get("expectWindow")
    current = foreground_handle()
    if expected_handle not in (None, ""):
        try:
            if current != int(expected_handle):
                return "前台窗口不是期望的窗口，已拒绝点击"
        except (TypeError, ValueError):
            return "无效的期望窗口句柄"
    if isinstance(expected_title, str) and expected_title.strip():
        current_title = window_title_of(current)
        if expected_title.strip().lower() not in current_title.lower():
            return f"前台窗口不是“{expected_title.strip()}”（当前：{current_title or '未知'}），已拒绝点击"
    return None


def background_requested(params):
    return str(params.get("mode", "")).strip().lower() == "background"


def virtual_screen_bounds():
    user32 = ctypes.windll.user32
    return {
        "x": int(user32.GetSystemMetrics(76)),
        "y": int(user32.GetSystemMetrics(77)),
        "width": int(user32.GetSystemMetrics(78)),
        "height": int(user32.GetSystemMetrics(79)),
    }


def clip_to_virtual_screen(bounds):
    screen = virtual_screen_bounds()
    left = max(bounds["x"], screen["x"])
    top = max(bounds["y"], screen["y"])
    right = min(bounds["x"] + bounds["width"], screen["x"] + screen["width"])
    bottom = min(bounds["y"] + bounds["height"], screen["y"] + screen["height"])
    if right <= left or bottom <= top:
        return None
    return (left, top, right, bottom)


def screenshot(params):
    path = params["path"]
    directory = os.path.dirname(path)
    if directory:
        os.makedirs(directory, exist_ok=True)
    target_window = params.get("window")
    target_handle = params.get("handle")
    if target_window not in (None, "") or target_handle not in (None, ""):
        control, handle, error = resolve_window({"window": target_window, "handle": target_handle})
        if error:
            return error
        bounds = window_bounds(handle)
        if not bounds or bounds["width"] <= 0 or bounds["height"] <= 0:
            return {"ok": False, "error": "窗口矩形为空，无法截图"}
        box = clip_to_virtual_screen(bounds)
        if box is None:
            return {"ok": False, "error": "窗口不在可见屏幕范围内"}
        image = ImageGrab.grab(bbox=box, all_screens=True)
        image.save(path, "PNG")
        return {
            "ok": True,
            "path": path,
            "width": image.width,
            "height": image.height,
            "window": {"handle": handle, "title": window_title_of(handle, control), "bounds": bounds},
        }
    image = ImageGrab.grab(all_screens=True)
    image.save(path, "PNG")
    return {"ok": True, "path": path, "width": image.width, "height": image.height}


def windows(_params):
    items = []
    try:
        top_level = auto.GetRootControl().GetChildren()
    except Exception as error:
        return {"ok": False, "error": f"无法枚举窗口: {error}"}
    for window in top_level:
        try:
            if not window.Name:
                continue
            handle = int(window.NativeWindowHandle or 0)
            item = {"title": window.Name, "class": window.ClassName, "handle": handle}
            bounds = window_bounds(handle)
            if bounds:
                item["bounds"] = bounds
            try:
                item["minimized"] = bool(auto.IsIconic(handle))
            except Exception:
                pass
            items.append(item)
        except Exception:
            continue
    return {"ok": True, "windows": items}


def activate(params):
    if background_requested(params):
        return {"ok": False, "error": "后台模式不允许激活/切换前台窗口"}
    title = params["title"]
    for window in auto.GetRootControl().GetChildren():
        try:
            if title.lower() in (window.Name or "").lower():
                window.SetActive()
                window.SetFocus()
                return {"ok": True, "title": window.Name}
        except Exception:
            continue
    return {"ok": False, "error": f"未找到窗口: {title}"}


def click(params):
    if background_requested(params):
        return {"ok": False, "error": "后台模式不允许真实鼠标点击"}
    refusal = foreground_refusal(params)
    if refusal:
        return {"ok": False, "error": refusal}
    x = int(params["x"])
    y = int(params["y"])
    button = params.get("button", "left")
    clicks = int(params.get("clicks", 1))
    pyautogui.click(x=x, y=y, button=button, clicks=clicks, interval=0.15)
    return {"ok": True}


def move(params):
    pyautogui.moveTo(int(params["x"]), int(params["y"]), duration=0.15)
    return {"ok": True}


def type_text(params):
    if background_requested(params):
        return {"ok": False, "error": "后台模式不允许键盘输入"}
    pyautogui.write(str(params["text"]), interval=0.01)
    return {"ok": True}


def key(params):
    if background_requested(params):
        return {"ok": False, "error": "后台模式不允许真实键盘按键"}
    pyautogui.hotkey(*str(params["keys"]).split("+")) if "+" in str(params["keys"]) else pyautogui.press(str(params["keys"]))
    return {"ok": True}


def scroll(params):
    pyautogui.scroll(int(params.get("amount", -3)))
    return {"ok": True}


def read_ax(params):
    control, handle, error = resolve_window(params)
    if error:
        return error
    max_elements = int_or_default(params.get("maxElements", params.get("max_elements")), DEFAULT_MAX_ELEMENTS)
    max_elements = max(1, min(MAX_ELEMENTS_LIMIT, max_elements))
    max_depth = int_or_default(params.get("maxDepth", params.get("max_depth")), DEFAULT_MAX_DEPTH)
    max_depth = max(1, min(MAX_DEPTH_LIMIT, max_depth))
    sequence = SNAPSHOT["sequence"] + 1
    elements = []
    records = {}
    stack = [(control, 0, "0")]
    truncated = False
    unreadable = 0
    while stack:
        if len(elements) >= max_elements:
            truncated = True
            break
        current, depth, path = stack.pop()
        info = describe_control(current)
        if info is None:
            if depth == 0:
                return {"ok": False, "error": "窗口已关闭或无法读取 UI Automation 树"}
            unreadable += 1
            continue
        element_id = info["runtimeId"] or f"path:{path}"
        if element_id in records:
            element_id = f"{element_id}#{len(elements)}"
        elements.append({
            "id": element_id,
            "name": info["name"],
            "controlType": info["controlType"],
            "automationId": info["automationId"],
            "bounds": info["bounds"],
            "isEnabled": info["isEnabled"],
            "focusable": info["focusable"],
        })
        records[element_id] = {
            "control": current,
            "runtimeId": info["runtimeId"],
            "name": info["name"],
            "controlType": info["controlType"],
            "automationId": info["automationId"],
            "bounds": info["bounds"],
            "windowHandle": handle,
        }
        if depth >= max_depth:
            try:
                if current.GetFirstChildControl() is not None:
                    truncated = True
            except Exception:
                pass
            continue
        try:
            children = current.GetChildren()
        except Exception:
            unreadable += 1
            continue
        for index in range(len(children) - 1, -1, -1):
            stack.append((children[index], depth + 1, f"{path}.{index}"))
    SNAPSHOT["sequence"] = sequence
    SNAPSHOT["handle"] = handle
    SNAPSHOT["elements"] = records
    return {
        "ok": True,
        "snapshot": sequence,
        "handle": handle,
        "title": window_title_of(handle, control),
        "elements": elements,
        "count": len(elements),
        "truncated": truncated,
        "unreadable": unreadable,
        "maxElements": max_elements,
        "maxDepth": max_depth,
    }


def resolve_element(params):
    """按最新 ax 快照找到元素，并确认名称/类型/automationId/边界未变。"""
    element_id = params.get("id")
    if not isinstance(element_id, str) or not element_id:
        return None, None, {"ok": False, "error": "需要 id（来自最新 computer_ax 的元素 id）"}
    record = SNAPSHOT["elements"].get(element_id)
    if record is None:
        return None, None, {"ok": False, "error": "元素 id 不在最新的 ax 快照中（旧快照或未知 id），请重新读取 computer_ax"}
    handle = record["windowHandle"]
    if not handle or auto.IsIconic(handle) or not auto.IsWindowVisible(handle):
        return None, None, {"ok": False, "error": "目标窗口已关闭、隐藏或最小化，请重新读取 computer_ax"}
    current = describe_control(record["control"])
    if current is None:
        return None, None, {"ok": False, "error": "元素已不存在（快照过期），请重新读取 computer_ax"}
    if record["runtimeId"] and current["runtimeId"] and record["runtimeId"] != current["runtimeId"]:
        return None, None, {"ok": False, "error": "元素身份已变化（快照过期），请重新读取 computer_ax"}
    changed = []
    for field in ("name", "controlType", "automationId", "bounds"):
        if current[field] != record[field]:
            changed.append(field)
    if changed:
        return None, None, {"ok": False, "error": f"元素已变化（{', '.join(changed)}），请重新读取 computer_ax 后再操作"}
    return record, current, None


def click_point(control, bounds):
    if bounds and bounds["width"] > 0 and bounds["height"] > 0:
        try:
            x, y, clickable = control.GetClickablePoint()
            if clickable:
                point = (int(x), int(y))
                if bounds["x"] <= point[0] < bounds["x"] + bounds["width"] and bounds["y"] <= point[1] < bounds["y"] + bounds["height"]:
                    return point
        except Exception:
            pass
        return (bounds["x"] + bounds["width"] // 2, bounds["y"] + bounds["height"] // 2)
    return None


def click_element(params):
    record, _current, error = resolve_element(params)
    if error:
        return error
    control = record["control"]
    for pattern_name, pattern_id, method_name in (
        ("Invoke", auto.PatternId.InvokePattern, "Invoke"),
        ("SelectionItem", auto.PatternId.SelectionItemPattern, "Select"),
    ):
        pattern = get_pattern(control, pattern_id)
        if pattern is None:
            continue
        try:
            if getattr(pattern, method_name)(waitTime=0.05):
                return {"ok": True, "dispatched": True, "used": "uia", "pattern": pattern_name, "id": params.get("id")}
        except Exception:
            continue
    handle = record["windowHandle"]
    if background_requested(params):
        return {"ok": False, "error": "后台模式不允许指针回退：该元素没有可用的 UI Automation 操作模式，请改用前台模式或换一个元素"}
    if foreground_handle() != handle:
        return {"ok": False, "error": "目标窗口不在前台，已拒绝指针回退；请先激活目标窗口并重新读取 computer_ax"}
    point = click_point(control, record["bounds"])
    if point is None:
        return {"ok": False, "error": "元素没有可点击位置（可能已不可见）"}
    button = params.get("button", "left")
    clicks = int(params.get("clicks", 1))
    pyautogui.click(x=point[0], y=point[1], button=button, clicks=clicks, interval=0.15)
    return {"ok": True, "dispatched": True, "used": "pointer", "id": params.get("id")}


def type_element(params):
    record, _current, error = resolve_element(params)
    if error:
        return error
    text = str(params["text"])
    control = record["control"]
    pattern = get_pattern(control, auto.PatternId.ValuePattern)
    if pattern is not None:
        try:
            read_only = bool(pattern.IsReadOnly)
        except Exception:
            read_only = False
        if not read_only:
            try:
                if pattern.SetValue(text, waitTime=0.05):
                    return {"ok": True, "dispatched": True, "used": "uia", "pattern": "Value", "id": params.get("id")}
            except Exception:
                pass
    handle = record["windowHandle"]
    if background_requested(params):
        return {"ok": False, "error": "后台模式不允许键盘回退：该元素没有可用的 ValuePattern，请改用前台模式或换一个元素"}
    if foreground_handle() != handle:
        return {"ok": False, "error": "目标窗口不在前台，已拒绝键盘回退；请先激活目标窗口并重新读取 computer_ax"}
    try:
        focused = bool(control.SetFocus())
    except Exception:
        focused = False
    if not focused:
        return {"ok": False, "error": "元素无法获得焦点，文本未输入"}
    pyautogui.write(text, interval=0.01)
    return {"ok": True, "dispatched": True, "used": "pointer", "id": params.get("id")}


HANDLERS = {
    "screenshot": screenshot,
    "windows": windows,
    "activate": activate,
    "click": click,
    "move": move,
    "type": type_text,
    "key": key,
    "scroll": scroll,
    "ax": read_ax,
    "click_element": click_element,
    "type_element": type_element,
}


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
            handler = HANDLERS.get(request.get("command"))
            if handler is None:
                result = {"ok": False, "error": f"未知命令: {request.get('command')}"}
            else:
                result = handler(request.get("params") or {})
        except Exception as error:
            result = {"ok": False, "error": str(error)}
        print(json.dumps(result, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
