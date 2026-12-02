#!/usr/bin/env python3
"""Per-stage readings for one load window from dev Prometheus (counts and timings only).

usage: stage.py <label> <end-rfc3339> <range, e.g. 75s> [more triples...]
Prints a JSON object per window. Reads through the kube API service proxy.
"""
import json
import os
import subprocess
import sys
import urllib.parse

KC = "/private/tmp/claude-501/-Users-taphuynh-Desktop-igglo-ARCAAI-hope-v2/196b1414-ebcc-4d58-8c70-8694d14c5317/scratchpad/kc.yaml"
BASE = "/k8s/clusters/c-nfhxq/api/v1/namespaces/hope-v2-dev/services/prometheus:9090/proxy/api/v1/query"


def q(expr, t):
    url = f"{BASE}?query={urllib.parse.quote(expr, safe='')}&time={t}"
    out = subprocess.run(["kubectl", "--server=https://rancher.taphuynh.dev/k8s/clusters/c-nfhxq", "--certificate-authority=/etc/ssl/cert.pem", "--token=" + os.environ["TOK"], "get", "--raw", url], capture_output=True, text=True)
    if out.returncode != 0:
        return None
    try:
        return json.loads(out.stdout)["data"]["result"]
    except Exception:
        return None


def scalar(expr, t):
    r = q(expr, t)
    if not r:
        return None
    try:
        v = float(r[0]["value"][1])
    except Exception:
        return None
    if v != v:  # NaN
        return None
    return round(v, 4)


def mean(metric, sel, R, t):
    s = f"{{{sel}}}" if sel else ""
    return scalar(f"sum(rate({metric}_sum{s}[{R}]))/sum(rate({metric}_count{s}[{R}]))", t)


def pct(metric, sel, R, t, p):
    s = f"{{{sel}}}" if sel else ""
    return scalar(f"histogram_quantile({p}, sum by (le) (rate({metric}_bucket{s}[{R}])))", t)


def rate(metric, sel, R, t):
    s = f"{{{sel}}}" if sel else ""
    return scalar(f"sum(rate({metric}{s}[{R}]))", t)


def window(label, t, R):
    o = {"label": label, "end": t, "range": R}
    # pool wrapper
    o["vllm_rps"] = rate("hope_vllm_requests_total", "", R, t)
    o["vllm_rps_200"] = rate("hope_vllm_requests_total", 'status="200"', R, t)
    o["vllm_rps_499"] = rate("hope_vllm_requests_total", 'status="499"', R, t)
    o["vllm_req_mean_s"] = mean("hope_vllm_request_seconds", "", R, t)
    o["vllm_req_p50_s"] = pct("hope_vllm_request_seconds", "", R, t, 0.5)
    o["vllm_req_p95_s"] = pct("hope_vllm_request_seconds", "", R, t, 0.95)
    o["vllm_wrapper_queue_mean_s"] = mean("hope_vllm_engine_queue_seconds", "", R, t)
    o["vllm_asr_rtf_mean"] = mean("hope_vllm_asr_rtf", "", R, t)
    # engine native
    o["eng_e2e_mean_s"] = mean("vllm:e2e_request_latency_seconds", "", R, t)
    o["eng_queue_mean_s"] = mean("vllm:request_queue_time_seconds", "", R, t)
    o["eng_inference_mean_s"] = mean("vllm:request_inference_time_seconds", "", R, t)
    o["eng_prefill_mean_s"] = mean("vllm:request_prefill_time_seconds", "", R, t)
    o["eng_decode_mean_s"] = mean("vllm:request_decode_time_seconds", "", R, t)
    o["eng_ttft_mean_s"] = mean("vllm:time_to_first_token_seconds", "", R, t)
    o["eng_prompt_tok_per_s"] = rate("vllm:prompt_tokens_total", "", R, t)
    o["eng_gen_tok_per_s"] = rate("vllm:generation_tokens_total", "", R, t)
    o["eng_gen_tok_per_req"] = mean("vllm:request_generation_tokens", "", R, t)
    o["eng_prompt_tok_per_req"] = mean("vllm:request_prompt_tokens", "", R, t)
    o["eng_iterations_per_s"] = rate("vllm:iteration_tokens_total_count", "", R, t)
    o["eng_tokens_per_iteration"] = mean("vllm:iteration_tokens_total", "", R, t)
    o["eng_running_avg"] = scalar(f"avg(avg_over_time(vllm:num_requests_running[{R}]))", t)
    o["eng_waiting_avg"] = scalar(f"avg(avg_over_time(vllm:num_requests_waiting[{R}]))", t)
    o["eng_running_max"] = scalar(f"max(max_over_time(vllm:num_requests_running[{R}]))", t)
    o["inflight_avg"] = scalar(f"avg(avg_over_time(hope_vllm_inflight[{R}]))", t)
    # stt service
    o["stt_infer_per_s"] = rate("stt_streaming_inference_latency_seconds_count", "", R, t)
    o["stt_infer_mean_s"] = mean("stt_streaming_inference_latency_seconds", "", R, t)
    o["stt_infer_p50_s"] = pct("stt_streaming_inference_latency_seconds", "", R, t, 0.5)
    o["stt_infer_p95_s"] = pct("stt_streaming_inference_latency_seconds", "", R, t, 0.95)
    o["stt_ingest_lag_mean_s"] = mean("stt_ingest_lag_seconds", "", R, t)
    o["stt_ingest_lag_p95_s"] = pct("stt_ingest_lag_seconds", "", R, t, 0.95)
    o["stt_ingest_batches_per_s"] = rate("stt_ingest_lag_seconds_count", "", R, t)
    o["stt_finals_per_s"] = rate("stt_streaming_utterances_total", 'is_final="true"', R, t)
    o["stt_endpoint_decisions_per_s"] = rate("stt_streaming_endpoint_decisions_total", "", R, t)
    o["stt_queue_dropped_per_s"] = rate("stt_streaming_inference_queue_dropped_total", "", R, t)
    for reason in ("semantic", "silence_timer", "flush", "force_emit"):
        o[f"stt_finals_{reason}_per_s"] = rate("stt_streaming_utterances_total", f'is_final="true",reason="{reason}"', R, t)
    dec = q(f"sum by (reason) (rate(stt_streaming_endpoint_decisions_total[{R}]))", t) or []
    o["stt_endpoint_decisions_by_reason_per_s"] = {r["metric"].get("reason", "?"): round(float(r["value"][1]), 3) for r in dec}
    o["vllm_rejections_in_window"] = scalar(f"sum(increase(hope_vllm_rejections_total[{R}]))", t)
    o["vllm_native_rejections_in_window"] = scalar(f"sum(increase(vllm:admission_rejections_total[{R}]))", t)
    o["stt_sessions_active_max"] = scalar(f"max(max_over_time(stt_streaming_sessions_active[{R}]))", t)
    o["nlp_http_rps"] = scalar(f'sum(rate(http_requests_total{{job=~".*nlp.*"}}[{R}]))', t)
    o["guardrail_http_rps"] = scalar(f'sum(rate(http_requests_total{{job=~".*guardrail.*"}}[{R}]))', t)
    o["nlp_ner_windows_in_window"] = scalar(f"sum(increase(nlp_ner_windows_total[{R}]))", t)
    o["nlp_documents_in_window"] = scalar(f"sum(increase(nlp_documents_processed_total[{R}]))", t)
    o["guardrail_screen_windows_computed_in_window"] = scalar(f"sum(increase(guardrail_screen_windows_computed_total[{R}]))", t)
    o["gpu0_mem_used_max_mib"] = scalar(f'max(max_over_time(DCGM_FI_DEV_FB_USED{{gpu="0"}}[{R}]))', t)
    # gateway
    o["gw_xadd_mean_s"] = mean("stt_gateway_audio_xadd_seconds", "", R, t)
    o["gw_xadd_p95_s"] = pct("stt_gateway_audio_xadd_seconds", "", R, t, 0.95)
    o["gw_xadd_per_s"] = rate("stt_gateway_audio_xadd_seconds_count", "", R, t)
    o["gw_relay_lag_mean_s"] = mean("stt_gateway_relay_lag_seconds", "", R, t)
    o["gw_relay_lag_p95_s"] = pct("stt_gateway_relay_lag_seconds", "", R, t, 0.95)
    o["gw_relay_per_s"] = rate("stt_gateway_relay_lag_seconds_count", "", R, t)
    o["gw_commit_mean_s"] = mean("stt_gateway_commit_latency_seconds", "", R, t)
    o["gw_commit_p95_s"] = pct("stt_gateway_commit_latency_seconds", "", R, t, 0.95)
    o["gw_audio_dropped_per_s"] = rate("stt_gateway_audio_ingest_dropped_total", "", R, t)
    # gpu
    for g in ("0", "1"):
        o[f"gpu{g}_util_avg"] = scalar(f'avg(avg_over_time(DCGM_FI_DEV_GPU_UTIL{{gpu="{g}"}}[{R}]))', t)
        o[f"gpu{g}_temp_max"] = scalar(f'max(max_over_time(DCGM_FI_DEV_GPU_TEMP{{gpu="{g}"}}[{R}]))', t)
        o[f"gpu{g}_power_avg_w"] = scalar(f'avg(avg_over_time(DCGM_FI_DEV_POWER_USAGE{{gpu="{g}"}}[{R}]))', t)
    # cpu (cores) and memory (MiB) per pod
    cpu = q(f'sum by (pod) (rate(container_cpu_usage_seconds_total{{namespace="hope-v2-dev",container!="",pod=~"hope-(api|stt|vllm-asr|redis)-.*"}}[{R}]))', t) or []
    o["cpu_cores"] = {r["metric"]["pod"].rsplit("-", 2)[0] if "redis" not in r["metric"]["pod"] else r["metric"]["pod"]: round(float(r["value"][1]), 3) for r in cpu}
    mem = q(f'sum by (pod) (max_over_time(container_memory_working_set_bytes{{namespace="hope-v2-dev",container!="",pod=~"hope-(api|stt|vllm-asr|redis)-.*"}}[{R}]))/1048576', t) or []
    o["mem_mib"] = {r["metric"]["pod"].rsplit("-", 2)[0] if "redis" not in r["metric"]["pod"] else r["metric"]["pod"]: round(float(r["value"][1])) for r in mem}
    thr = q(f'sum by (pod) (rate(container_cpu_cfs_throttled_periods_total{{namespace="hope-v2-dev",pod=~"hope-(api|stt|vllm-asr)-.*"}}[{R}]))/sum by (pod) (rate(container_cpu_cfs_periods_total{{namespace="hope-v2-dev",pod=~"hope-(api|stt|vllm-asr)-.*"}}[{R}]))', t) or []
    o["cpu_throttled_ratio"] = {r["metric"]["pod"].rsplit("-", 2)[0]: round(float(r["value"][1]), 3) for r in thr if r["value"][1] != "NaN"}
    return o


if __name__ == "__main__":
    a = sys.argv[1:]
    res = [window(a[i], a[i + 1], a[i + 2]) for i in range(0, len(a), 3)]
    print(json.dumps(res, indent=1))
