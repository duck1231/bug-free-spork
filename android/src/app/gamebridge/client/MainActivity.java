package app.gamebridge.client;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.AssetManager;
import android.graphics.Color;
import android.hardware.input.InputManager;
import android.os.Build;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.view.MotionEvent;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Bundle;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/**
 * GameBridge Android app: a full-screen WebView. It first shows a bundled
 * picker page (served from https://appassets.androidplatform.net) that finds
 * GameBridge on the PC with a UDP broadcast on the LAN, then shows the UI the
 * PC itself serves (http://PC-IP:8080), so app and PC are always the same
 * version and all requests are same-origin. Controllers are read natively and
 * handed to the page (client/src/nativepad.ts).
 */
public class MainActivity extends Activity {
    static final String ORIGIN = "https://appassets.androidplatform.net";
    static final int DISCOVERY_PORT = 47999;

    private WebView web;
    private FrameLayout root;
    private View fullscreenView;
    private WebChromeClient.CustomViewCallback fullscreenCallback;
    private SharedPreferences prefs;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("gamebridge", MODE_PRIVATE);
        Window w = getWindow();
        w.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        w.setStatusBarColor(Color.BLACK);
        w.setNavigationBarColor(Color.BLACK);

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#0d0b1a"));
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0d0b1a"));
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setUserAgentString(s.getUserAgentString() + " GameBridgeAndroid/1.0");

        web.addJavascriptInterface(new Bridge(), "GBAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                return serveAsset(req.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (trusted(u)) return false;
                // External links (e.g. help pages) open in the browser.
                try {
                    startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW, u));
                } catch (Exception ignored) { }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                if (trusted(request.getOrigin())) request.grant(request.getResources());
                else request.deny();
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (fullscreenView != null) { callback.onCustomViewHidden(); return; }
                fullscreenView = view;
                fullscreenCallback = callback;
                root.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                immersive();
            }

            @Override
            public void onHideCustomView() {
                if (fullscreenView == null) return;
                root.removeView(fullscreenView);
                fullscreenView = null;
                if (fullscreenCallback != null) fullscreenCallback.onCustomViewHidden();
                fullscreenCallback = null;
            }
        });

        InputManager im = (InputManager) getSystemService(Context.INPUT_SERVICE);
        if (im != null) im.registerInputDeviceListener(new InputManager.InputDeviceListener() {
            @Override public void onInputDeviceAdded(int id) { }
            @Override public void onInputDeviceChanged(int id) { }
            @Override public void onInputDeviceRemoved(int id) { padRemoved(id); }
        }, null);

        if (state != null) web.restoreState(state);
        else web.loadUrl(ORIGIN + "/_gb/picker.html?auto=1");
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) immersive();
    }

    @SuppressWarnings("deprecation")
    private void immersive() {
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_FULLSCREEN);
    }

    @Override
    protected void onPause() {
        super.onPause();
        web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }

    /** Pages the app may show: the bundled picker and the chosen PC. */
    private boolean trusted(Uri u) {
        if (u == null) return false;
        String o = u.getScheme() + "://" + u.getAuthority();
        if (ORIGIN.equals(o)) return true;
        Uri srv = Uri.parse(prefs.getString("server", ""));
        return srv.getScheme() != null && o.equalsIgnoreCase(srv.getScheme() + "://" + srv.getAuthority());
    }

    // ---- controllers: read natively, pushed to the page (see client/src/nativepad.ts) ----

    private static final class Pad {
        int slot, buttons;
        float lx, ly, rx, ry, lt, rt;
        int hat;
        String name;
    }
    private final Map<Integer, Pad> pads = new HashMap<>();

    private static boolean isGamepadSource(int src) {
        return (src & InputDevice.SOURCE_GAMEPAD) == InputDevice.SOURCE_GAMEPAD
                || (src & InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK;
    }

    private Pad pad(InputDevice dev) {
        Pad p = pads.get(dev.getId());
        if (p != null) return p;
        boolean[] used = new boolean[4];
        for (Pad q : pads.values()) used[q.slot] = true;
        int slot = -1;
        for (int i = 0; i < 4; i++) if (!used[i]) { slot = i; break; }
        if (slot < 0) return null;
        p = new Pad();
        p.slot = slot;
        p.name = dev.getName() + " (Vendor: " + String.format("%04x", dev.getVendorId()) + " Product: " + String.format("%04x", dev.getProductId()) + ")";
        pads.put(dev.getId(), p);
        return p;
    }

    private static int buttonBit(int keyCode) {
        switch (keyCode) {
            case KeyEvent.KEYCODE_BUTTON_A: return 0;
            case KeyEvent.KEYCODE_BUTTON_B: return 1;
            case KeyEvent.KEYCODE_BUTTON_X: return 2;
            case KeyEvent.KEYCODE_BUTTON_Y: return 3;
            case KeyEvent.KEYCODE_BUTTON_L1: return 4;
            case KeyEvent.KEYCODE_BUTTON_R1: return 5;
            case KeyEvent.KEYCODE_BUTTON_L2: return 6;
            case KeyEvent.KEYCODE_BUTTON_R2: return 7;
            case KeyEvent.KEYCODE_BUTTON_SELECT: case KeyEvent.KEYCODE_BACK: return 8;
            case KeyEvent.KEYCODE_BUTTON_START: case KeyEvent.KEYCODE_MENU: return 9;
            case KeyEvent.KEYCODE_BUTTON_THUMBL: return 10;
            case KeyEvent.KEYCODE_BUTTON_THUMBR: return 11;
            case KeyEvent.KEYCODE_DPAD_UP: return 12;
            case KeyEvent.KEYCODE_DPAD_DOWN: return 13;
            case KeyEvent.KEYCODE_DPAD_LEFT: return 14;
            case KeyEvent.KEYCODE_DPAD_RIGHT: return 15;
            case KeyEvent.KEYCODE_BUTTON_MODE: return 16;
            default: return -1;
        }
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        InputDevice dev = e.getDevice();
        if (dev != null && isGamepadSource(e.getSource()) && !dev.isVirtual()) {
            int bit = buttonBit(e.getKeyCode());
            Pad p = bit >= 0 ? pad(dev) : null;
            if (p != null) {
                if (e.getAction() == KeyEvent.ACTION_DOWN) p.buttons |= 1 << bit;
                else if (e.getAction() == KeyEvent.ACTION_UP) p.buttons &= ~(1 << bit);
                pushPad(p);
                return true; // consumed: also stops Android turning B into "Back"
            }
        }
        return super.dispatchKeyEvent(e);
    }

    private static float axis(MotionEvent e, InputDevice dev, int a, int fallback) {
        if (dev.getMotionRange(a, e.getSource()) == null && fallback >= 0) a = fallback;
        return dev.getMotionRange(a, e.getSource()) == null ? 0f : e.getAxisValue(a);
    }

    @Override
    public boolean dispatchGenericMotionEvent(MotionEvent e) {
        InputDevice dev = e.getDevice();
        if (dev != null && isGamepadSource(e.getSource()) && e.getAction() == MotionEvent.ACTION_MOVE) {
            Pad p = pad(dev);
            if (p != null) {
                p.lx = axis(e, dev, MotionEvent.AXIS_X, -1);
                p.ly = axis(e, dev, MotionEvent.AXIS_Y, -1);
                p.rx = axis(e, dev, MotionEvent.AXIS_Z, MotionEvent.AXIS_RX);
                p.ry = axis(e, dev, MotionEvent.AXIS_RZ, MotionEvent.AXIS_RY);
                p.lt = Math.max(axis(e, dev, MotionEvent.AXIS_LTRIGGER, -1), axis(e, dev, MotionEvent.AXIS_BRAKE, -1));
                p.rt = Math.max(axis(e, dev, MotionEvent.AXIS_RTRIGGER, -1), axis(e, dev, MotionEvent.AXIS_GAS, -1));
                float hx = axis(e, dev, MotionEvent.AXIS_HAT_X, -1), hy = axis(e, dev, MotionEvent.AXIS_HAT_Y, -1);
                p.hat = (hy < -0.5f ? 1 << 12 : 0) | (hy > 0.5f ? 1 << 13 : 0) | (hx < -0.5f ? 1 << 14 : 0) | (hx > 0.5f ? 1 << 15 : 0);
                pushPad(p);
                return true;
            }
        }
        return super.dispatchGenericMotionEvent(e);
    }

    private static String f(float v) {
        return String.format(java.util.Locale.ROOT, "%.3f", v);
    }

    private void pushPad(Pad p) {
        String js = "window.__gbPad&&window.__gbPad(" + p.slot + "," + JSONObject.quote(p.name) + "," + (p.buttons | p.hat)
                + ",[" + f(p.lx) + "," + f(p.ly) + "," + f(p.rx) + "," + f(p.ry) + "]," + f(p.lt) + "," + f(p.rt) + ")";
        web.evaluateJavascript(js, null);
    }

    private void padRemoved(int deviceId) {
        Pad p = pads.remove(deviceId);
        if (p != null) web.evaluateJavascript("window.__gbPadGone&&window.__gbPadGone(" + p.slot + ")", null);
    }

    @SuppressWarnings("deprecation")
    private void rumble(int slot, float strong, float weak, int ms) {
        for (Map.Entry<Integer, Pad> en : pads.entrySet()) {
            if (en.getValue().slot != slot) continue;
            InputDevice dev = InputDevice.getDevice(en.getKey());
            if (dev == null) return;
            Vibrator v = dev.getVibrator();
            if (v == null || !v.hasVibrator()) return;
            float m = Math.max(strong, weak);
            if (m <= 0 || ms <= 0) { v.cancel(); return; }
            int amp = Math.max(1, Math.min(255, Math.round(m * 255)));
            if (Build.VERSION.SDK_INT >= 26) v.vibrate(VibrationEffect.createOneShot(Math.min(ms, 5000), amp));
            else v.vibrate(Math.min(ms, 5000));
            return;
        }
    }

    @Override
    public void onBackPressed() {
        if (fullscreenView != null) {
            web.getWebChromeClient().onHideCustomView();
        } else if (web.canGoBack()) {
            web.goBack();
        } else {
            super.onBackPressed();
        }
    }

    // ---- bundled UI ----

    private static final Map<String, String> MIME = new HashMap<>();
    static {
        MIME.put("html", "text/html");
        MIME.put("js", "text/javascript");
        MIME.put("css", "text/css");
        MIME.put("svg", "image/svg+xml");
        MIME.put("png", "image/png");
        MIME.put("json", "application/json");
        MIME.put("webmanifest", "application/manifest+json");
        MIME.put("ico", "image/x-icon");
    }

    private WebResourceResponse serveAsset(Uri u) {
        if (!"https".equals(u.getScheme()) || !"appassets.androidplatform.net".equals(u.getHost())) return null;
        String path = u.getPath() == null ? "/" : u.getPath();
        if (path.contains("..")) return notFound();
        String asset = path.startsWith("/_gb/") ? path.substring(1) : "web" + path; // web/ holds the icon only
        AssetManager am = getAssets();
        InputStream in = null;
        if (!asset.endsWith("/")) {
            try { in = am.open(asset); } catch (IOException ignored) { }
        }
        if (in == null) return notFound();
        String ext = asset.substring(asset.lastIndexOf('.') + 1);
        String mime = MIME.containsKey(ext) ? MIME.get(ext) : "application/octet-stream";
        WebResourceResponse r = new WebResourceResponse(mime, "utf-8", in);
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-cache");
        r.setResponseHeaders(h);
        return r;
    }

    private static WebResourceResponse notFound() {
        WebResourceResponse r = new WebResourceResponse("text/plain", "utf-8",
                new java.io.ByteArrayInputStream("not found".getBytes(StandardCharsets.UTF_8)));
        r.setStatusCodeAndReasonPhrase(404, "Not Found");
        return r;
    }

    // ---- JavaScript bridge (window.GBAndroid) ----

    private void callback(final String id, final String json) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                web.evaluateJavascript("window.gbCallback&&window.gbCallback(" + JSONObject.quote(id) + "," + json + ")", null);
            }
        });
    }

    private class Bridge {
        /** The PC server the UI should talk to, e.g. http://192.168.1.20:8080 (empty if none chosen). */
        @JavascriptInterface
        public String server() {
            return prefs.getString("server", "");
        }

        @JavascriptInterface
        public String serverName() {
            return prefs.getString("serverName", "");
        }

        /** Controller rumble from the page (navigator.getGamepads()[i].vibrationActuator). */
        @JavascriptInterface
        public void rumble(final int index, final float strong, final float weak, final int ms) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() { MainActivity.this.rumble(index, strong, weak, ms); }
            });
        }

        /** Save the server and open the GameBridge UI it serves. */
        @JavascriptInterface
        public void connect(final String url, String name) {
            prefs.edit().putString("server", url).putString("serverName", name == null ? "" : name).apply();
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    web.loadUrl(url + "/");
                    web.postDelayed(new Runnable() {
                        @Override
                        public void run() { web.clearHistory(); }
                    }, 1000);
                }
            });
        }

        /** Go back to the PC picker. */
        @JavascriptInterface
        public void choose() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() { web.loadUrl(ORIGIN + "/_gb/picker.html?auto=0"); }
            });
        }

        /** Async: checks http://…/api/health, then calls gbCallback(id, true|false). */
        @JavascriptInterface
        public void health(final String id, final String base) {
            new Thread(new Runnable() {
                @Override
                public void run() { callback(id, ping(base, 2000) ? "true" : "false"); }
            }).start();
        }

        /** Async: broadcasts on the LAN for ~1.5 s, then calls gbCallback(id, [{name, url}]). */
        @JavascriptInterface
        public void discover(final String id) {
            new Thread(new Runnable() {
                @Override
                public void run() { callback(id, discoverLan().toString()); }
            }).start();
        }
    }

    static boolean ping(String base, int timeoutMs) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(base.replaceAll("/+$", "") + "/api/health").openConnection();
            c.setConnectTimeout(timeoutMs);
            c.setReadTimeout(timeoutMs);
            return c.getResponseCode() == 200;
        } catch (Exception e) {
            return false;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private JSONArray discoverLan() {
        JSONArray out = new JSONArray();
        WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        WifiManager.MulticastLock lock = null;
        DatagramSocket sock = null;
        try {
            if (wifi != null) {
                lock = wifi.createMulticastLock("gamebridge-discovery");
                lock.setReferenceCounted(false);
                lock.acquire();
            }
            sock = new DatagramSocket();
            sock.setBroadcast(true);
            sock.setSoTimeout(250);
            byte[] msg = "GAMEBRIDGE?".getBytes(StandardCharsets.UTF_8);
            Set<String> targets = new HashSet<>();
            targets.add("255.255.255.255");
            if (wifi != null && wifi.getDhcpInfo() != null) {
                @SuppressWarnings("deprecation")
                int ip = wifi.getDhcpInfo().ipAddress, mask = wifi.getDhcpInfo().netmask;
                if (ip != 0 && mask != 0) {
                    int b = (ip & mask) | ~mask;
                    targets.add((b & 0xff) + "." + ((b >> 8) & 0xff) + "." + ((b >> 16) & 0xff) + "." + ((b >>> 24) & 0xff));
                }
            }
            Set<String> seen = new HashSet<>();
            long end = System.currentTimeMillis() + 1600;
            int round = 0;
            while (System.currentTimeMillis() < end) {
                if (round++ % 3 == 0) {
                    for (String t : targets) {
                        try {
                            sock.send(new DatagramPacket(msg, msg.length, InetAddress.getByName(t), DISCOVERY_PORT));
                        } catch (IOException ignored) { }
                    }
                }
                byte[] buf = new byte[512];
                DatagramPacket p = new DatagramPacket(buf, buf.length);
                try {
                    sock.receive(p);
                } catch (SocketTimeoutException t) {
                    continue;
                }
                try {
                    JSONObject j = new JSONObject(new String(p.getData(), 0, p.getLength(), StandardCharsets.UTF_8));
                    if (!"gamebridge".equals(j.optString("app"))) continue;
                    String url = "http://" + p.getAddress().getHostAddress() + ":" + j.optInt("port", 8080);
                    if (seen.add(url)) {
                        JSONObject r = new JSONObject();
                        r.put("name", j.optString("name", p.getAddress().getHostAddress()));
                        r.put("url", url);
                        out.put(r);
                    }
                } catch (Exception ignored) { }
            }
        } catch (Exception ignored) {
        } finally {
            if (sock != null) sock.close();
            if (lock != null) lock.release();
        }
        return out;
    }
}
