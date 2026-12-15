// Package stream captures the host screen/audio with ffmpeg (hardware encoders
// where available) and streams it to clients over WebRTC.
package stream

import (
	"context"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

// Encoder candidates, best first. AMD (AMF), NVIDIA (NVENC) and Intel (QSV) are
// hardware encoders; libx264 is the CPU fallback.
var H264Encoders = []string{"h264_nvenc", "h264_amf", "h264_qsv", "h264_vaapi", "h264_videotoolbox", "libx264"}

// OtherEncoders are probed only to report capabilities (HEVC/AV1 streaming is not wired up yet).
var OtherEncoders = []string{"hevc_nvenc", "hevc_amf", "hevc_qsv", "av1_nvenc", "av1_amf", "av1_qsv"}

// ProbeEncoder checks that ffmpeg can actually open the encoder on this machine
// (being compiled into ffmpeg is not enough: it needs the GPU and driver).
func ProbeEncoder(ffmpeg, enc string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	args := []string{"-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=black:s=640x360:r=30:d=0.2"}
	if enc == "h264_vaapi" {
		args = append(args, "-vaapi_device", "/dev/dri/renderD128", "-vf", "format=nv12,hwupload")
	} else {
		args = append(args, "-pix_fmt", "yuv420p")
	}
	args = append(args, "-frames:v", "3", "-c:v", enc, "-f", "null", "-")
	return exec.CommandContext(ctx, ffmpeg, args...).Run() == nil
}

// DetectEncoders returns the usable H.264 encoders (best first) and other codecs found.
func DetectEncoders(ffmpeg string) (h264 []string, other []string) {
	for _, e := range H264Encoders {
		if ProbeEncoder(ffmpeg, e) {
			h264 = append(h264, e)
		}
	}
	for _, e := range OtherEncoders {
		if ProbeEncoder(ffmpeg, e) {
			other = append(other, e)
		}
	}
	return
}

// Quality is the requested stream format.
type Quality struct {
	Width       int `json:"width"`
	Height      int `json:"height"`
	FPS         int `json:"fps"`
	BitrateKbps int `json:"bitrateKbps"`
}

// Normalize clamps to supported values.
func (q Quality) Normalize() Quality {
	if q.Width <= 0 || q.Height <= 0 {
		q.Width, q.Height = 1920, 1080
	}
	q.Width = clampInt(q.Width, 320, 3840) &^ 1
	q.Height = clampInt(q.Height, 240, 2160) &^ 1
	switch {
	case q.FPS <= 0:
		q.FPS = 60
	case q.FPS > 120:
		q.FPS = 120
	case q.FPS < 15:
		q.FPS = 15
	}
	if q.BitrateKbps <= 0 {
		q.BitrateKbps = 20000
	}
	q.BitrateKbps = clampInt(q.BitrateKbps, 500, 150000)
	return q
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// encoderArgs returns low-latency settings for each encoder.
func encoderArgs(enc string, q Quality) []string {
	br := strconv.Itoa(q.BitrateKbps) + "k"
	// ~1 frame of VBV buffer keeps frame sizes even, which matters more than quality for latency.
	buf := strconv.Itoa(max(q.BitrateKbps/q.FPS*2, 200)) + "k"
	gop := strconv.Itoa(q.FPS) // keyframe each second for fast recovery after packet loss
	common := []string{"-b:v", br, "-maxrate", br, "-bufsize", buf, "-g", gop, "-bf", "0"}
	var a []string
	switch enc {
	case "h264_nvenc":
		a = []string{"-c:v", enc, "-preset", "p1", "-tune", "ull", "-zerolatency", "1", "-rc", "cbr", "-delay", "0", "-pix_fmt", "yuv420p"}
	case "h264_amf":
		a = []string{"-c:v", enc, "-usage", "ultralowlatency", "-quality", "speed", "-rc", "cbr", "-header_spacing", gop, "-pix_fmt", "nv12"}
	case "h264_qsv":
		a = []string{"-c:v", enc, "-preset", "veryfast", "-low_delay_brc", "1", "-async_depth", "1", "-pix_fmt", "nv12"}
	case "h264_vaapi":
		a = []string{"-c:v", enc, "-rc_mode", "CBR"}
	case "h264_videotoolbox":
		a = []string{"-c:v", enc, "-realtime", "1", "-prio_speed", "1", "-pix_fmt", "nv12"}
	default:
		a = []string{"-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-profile:v", "baseline", "-pix_fmt", "yuv420p"}
	}
	return append(a, common...)
}

// IsHardware reports whether enc is a GPU encoder.
func IsHardware(enc string) bool { return !strings.HasPrefix(enc, "lib") }
