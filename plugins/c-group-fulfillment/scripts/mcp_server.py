"""Local stdio MCP transport for the C-group workflow."""

from contextlib import redirect_stdout
from dataclasses import dataclass
import json
import sys
from typing import Callable

import operations


STRING = {"type": "string", "minLength": 1}
PATHS = {"type": "array", "items": STRING}
BOOLEAN = {"type": "boolean"}
MAPPING = {"type": "object", "additionalProperties": STRING}


@dataclass(frozen=True)
class Tool:
    handler: Callable
    description: str
    required: tuple
    optional: dict
    read_only: bool = False

    def schema(self, name):
        return {
            "name": name, "description": self.description,
            "inputSchema": {"type": "object",
                            "properties": {**dict(self.required), **self.optional},
                            "required": [key for key, _ in self.required],
                            "additionalProperties": False},
            "annotations": {"readOnlyHint": self.read_only, "destructiveHint": False},
        }


TOOLS = {
    "inspect_orders": Tool(operations.inspect_orders, "预检 ERP 工作包、印花来源和待核对分拣。",
                           (("package", STRING),), {"library_root": STRING}, True),
    "check_names": Tool(operations.check_names, "读取 ERP 品名，可传入商品主表补齐缺失品名。",
                        (("package", STRING),), {"catalogue": STRING, "factory_overrides": STRING}, True),
    "search_prints": Tool(operations.search_prints, "默认批查陈凯歌第一工作流和潘家宇，返回各 SKU 的印花候选、复核状态和查找范围。",
                          (), {"package": STRING, "skus": PATHS, "root": STRING, "factory_overrides": STRING,
                               "refresh": BOOLEAN, "filenames_only": BOOLEAN, "subdirectories": PATHS,
                               "full_scan": BOOLEAN}, True),
    "prepare_stock": Tool(operations.prepare_stock, "生成备货、标签和排版暂存。仅使用新的本地运行目录。",
                           (("packages", {**PATHS, "minItems": 1}), ("run", STRING)),
                           {"catalogue": STRING, "eight_order_id": STRING, "artwork": PATHS, "templates": MAPPING, "previous_run": STRING,
                            "factory_overrides": STRING, "library_root": STRING, "preparation_date": STRING,
                            "separate_sku": PATHS, "separate_dispatch": STRING, "needs_restoration": PATHS}),
    "run_layout": Tool(operations.run_layout, "运行当前暂存中的 Photoshop 排版并核验结果。",
                        (("run", STRING),), {}),
    "verify_delivery": Tool(operations.verify_delivery, "验收当前暂存的备货表、品名、标签、数量和排版。",
                             (("run", STRING),), {}),
    "publish_delivery": Tool(operations.publish_delivery, "验收后把备货目录发布到共享盘或指定根目录。",
                              (("run", STRING),), {"share_root": STRING, "revised": BOOLEAN}),
}


def tool_result(text, *, error=False):
    return {"content": [{"type": "text", "text": text}], "isError": error}


def request_result(method, params):
    if method == "initialize":
        supported = {"2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"}
        version = params.get("protocolVersion")
        return {"protocolVersion": version if version in supported else "2025-11-25",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "c-group-fulfillment", "version": "1.4.2"}}
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools": [tool.schema(name) for name, tool in TOOLS.items()]}
    if method == "tools/call":
        name = params.get("name")
        if name not in TOOLS:
            return tool_result(f"工具不存在：{name}", error=True)
        try:
            with redirect_stdout(sys.stderr):
                output = TOOLS[name].handler(**params.get("arguments", {}))
            return tool_result(json.dumps(output, ensure_ascii=False))
        except (OSError, ValueError, TypeError, KeyError) as error:
            return tool_result(str(error), error=True)
    raise LookupError(method)


def serve():
    def send(payload):
        print(json.dumps({"jsonrpc": "2.0", **payload}, ensure_ascii=False), flush=True)

    for line in sys.stdin:
        try:
            request = json.loads(line)
        except ValueError:
            send({"id": None, "error": {"code": -32700, "message": "Invalid JSON"}})
            continue
        if not isinstance(request, dict):
            send({"id": None, "error": {"code": -32600, "message": "Invalid request"}})
            continue
        if "id" not in request:
            continue
        identifier = request["id"]
        try:
            result = request_result(request.get("method"), request.get("params") or {})
        except LookupError:
            send({"id": identifier, "error": {"code": -32601, "message": "Method not found"}})
        else:
            send({"id": identifier, "result": result})


if __name__ == "__main__":
    serve()
