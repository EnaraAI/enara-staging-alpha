"""Smaller face decoder for the avatar scale test (claude/lms-avatar-scale, test app only).

The SPADE face decoder turns a (B, 256, 64, 64) feature into a (B, 3, 512, 512) face. It is fully convolutional except
for 4 Resize nodes with fixed sizes, so with those sizes scaled it runs at (B, 256, S, S) -> (B, 3, 8S, 8S): the GPU
work drops with S^2. On the 1280x720 stream the 512 face is shown at about 290 px (crop side), so 8S = 320 (S=40)
keeps every shown pixel; at 854x480 the face is about 193 px, so S=28 (224) does.

usage (renderer env):  python avscale_dec.py check            CPU only: surgery + ONNX Runtime CPU run at S=64/40/28
                       python avscale_dec.py build <S> <out>  TensorRT FP16 engine, batch 1..5 (needs the GPU)
"""
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, "/opt/avtr1/scripts")


def onnx_path():
    for root in ("/work/avtr1/L40S", "/work/avtr1/dl"):
        c = sorted(p for p in Path(root).rglob("*.onnx") if "decoder" in p.name.lower() and "avtr1" not in p.name.lower())
        if c:
            return c[0]
    raise FileNotFoundError("no decoder onnx under /work/avtr1")


def surgered(S):
    import onnx
    import onnx_graphsurgeon as gs

    import build_renderer_engines as B
    model = onnx.load(str(onnx_path()))
    del model.graph.value_info[:]  # the intermediate shapes pin 64 x 64; TensorRT / ORT re-infer them
    graph = gs.import_onnx(model)
    feature = next(t for t in graph.inputs if t.name == "feature")
    b1 = B._make_batch_scalar(graph, feature, prefix="dec_dyn_batch")
    sizes = []
    for node in graph.nodes:
        if node.op != "Resize" or len(node.inputs) < 4 or not isinstance(node.inputs[3], gs.Constant):
            continue
        v = node.inputs[3].values.tolist()
        if len(v) != 4 or v[0] != 1:
            continue
        h, w = v[2] * S // 64, v[3] * S // 64
        sizes.append([v[2], h])
        prefix = f"dec_resize_{node.name.replace('/', '_')}"
        node.inputs[3] = B._concat_shape(graph, [b1, B._i64(f"{prefix}/rest", [v[1], h, w])], prefix=prefix)
    for t in graph.inputs:
        if t.name == "feature":
            t.shape = ["batch", 256, S, S]
    for t in graph.outputs:
        t.shape = ["batch", 3, 8 * S, 8 * S] if t.name == "output" else ["batch"] + list(t.shape)[1:]
    for t in graph.tensors().values():  # no stale intermediate shapes
        if t not in graph.inputs and t not in graph.outputs and not isinstance(t, gs.Constant):
            t.shape = None
    graph.cleanup().toposort()
    model = gs.export_onnx(graph)
    B._symbolize_batch(model)
    return model, sizes


def check():
    import numpy as np
    import onnxruntime as ort
    out = {"onnx": str(onnx_path())}
    rs = np.random.default_rng(0)
    ref = None
    for S in (64, 40, 28):
        t = time.time()
        model, sizes = surgered(S)
        so = ort.SessionOptions()
        so.intra_op_num_threads = 4
        sess = ort.InferenceSession(model.SerializeToString(), so, providers=["CPUExecutionProvider"])
        x = (rs.standard_normal((1, 256, 64, 64)).astype(np.float32) * 0.5)
        if S != 64:  # the same feature, area-resized (as the GPU path does)
            import torch
            x = torch.nn.functional.interpolate(torch.from_numpy(x), size=(S, S), mode="area").numpy()
        t1 = time.time()
        y = sess.run(None, {"feature": x})[0]
        r = {"resize_sizes": sizes, "out_shape": list(y.shape), "finite": bool(np.isfinite(y).all()),
             "cpu_run_s": round(time.time() - t1, 2), "surgery_s": round(t1 - t, 2)}
        if S == 64:
            ref = y
        out[f"S{S}"] = r
        print("DEC", S, json.dumps(r), flush=True)
    print("DEC_CHECK " + json.dumps(out), flush=True)


def build(S, dst, max_batch=5):
    import tensorrt as trt

    import build_renderer_engines as B
    model, sizes = surgered(S)
    logger = B._FilteredLogger()
    trt.init_libnvinfer_plugins(logger, "")
    builder = trt.Builder(logger)
    network = builder.create_network(1 << int(trt.NetworkDefinitionCreationFlag.EXPLICIT_BATCH))
    parser = trt.OnnxParser(network, logger)
    if not parser.parse(model.SerializeToString()):
        raise RuntimeError("onnx parse: " + "; ".join(str(parser.get_error(i)) for i in range(parser.num_errors)))
    config = builder.create_builder_config()
    config.set_flag(trt.BuilderFlag.FP16)
    config.set_flag(trt.BuilderFlag.PREFER_PRECISION_CONSTRAINTS)
    p = builder.create_optimization_profile()
    p.set_shape("feature", (1, 256, S, S), (max_batch, 256, S, S), (max_batch, 256, S, S))
    config.add_optimization_profile(p)
    t = time.time()
    plan = builder.build_serialized_network(network, config)
    if plan is None:
        raise RuntimeError("TensorRT build failed")
    Path(dst).write_bytes(bytes(plan))
    print("DEC_BUILT " + json.dumps({"S": S, "s": round(time.time() - t, 1), "mb": round(Path(dst).stat().st_size / 1e6, 1),
                                     "resize_sizes": sizes}), flush=True)


if __name__ == "__main__":
    if sys.argv[1] == "check":
        check()
    else:
        build(int(sys.argv[2]), sys.argv[3])
