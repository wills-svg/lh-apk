package com.termux.lh;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.DownloadManager;
import android.content.Context;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

public class MainActivity extends Activity {
    private static final String URL = "http://127.0.0.1:3777/";
    private static final String PREFIX = "http://127.0.0.1:3777";

    private WebView web;
    private LinearLayout errorBox;
    private ProgressBar progress;
    private ValueCallback<Uri[]> fileUploadCallback;
    private boolean pageFailed;
    private int retryBackoffMs = 1500;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.rgb(16, 16, 18));
        root.setKeepScreenOn(true);

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setLayoutParams(new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        progress.setMax(100);

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        web.setLayoutParams(new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                String u = req.getUrl().toString();
                return !(u.startsWith(PREFIX) || u.startsWith("http://localhost:3777"));
            }
            @Override
            public void onPageFinished(WebView v, String url) {
                if (!pageFailed) {
                    progress.setVisibility(View.GONE);
                    retryBackoffMs = 1500;
                }
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView v, int newProgress) {
                if (newProgress < 100) {
                    progress.setVisibility(View.VISIBLE);
                    progress.setProgress(newProgress);
                } else {
                    progress.setVisibility(View.GONE);
                }
            }
            // notes import / any <input type=file>
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> callback,
                                             FileChooserParams params) {
                if (fileUploadCallback != null) {
                    fileUploadCallback.onReceiveValue(null);
                }
                fileUploadCallback = callback;
                try {
                    startActivityForResult(params.createIntent(), 42);
                } catch (Exception e) {
                    fileUploadCallback = null;
                    return false;
                }
                return true;
            }
        });

        // chat exports and other downloads go through the system DownloadManager
        web.setDownloadListener(new DownloadListener() {
            public void onDownloadStart(String url, String agent, String disposition,
                                        String mimetype, long size) {
                try {
                    DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                    req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS,
                        "learnharness-" + System.currentTimeMillis());
                    String cookie = CookieManager.getInstance().getCookie(url);
                    if (cookie != null) req.addRequestHeader("cookie", cookie);
                    DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                    dm.enqueue(req);
                    Toast.makeText(MainActivity.this, "Download started", Toast.LENGTH_SHORT).show();
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Download failed: " + e.getMessage(), Toast.LENGTH_LONG).show();
                }
            }
        });

        errorBox = new LinearLayout(this);
        errorBox.setOrientation(LinearLayout.VERTICAL);
        errorBox.setGravity(android.view.Gravity.CENTER);
        errorBox.setVisibility(View.GONE);
        TextView t = new TextView(this);
        t.setText("LearnHarness server not reachable.\n\nStart it in Termux:\n"
            + "tmux new -d -s lhserve 'cd ~/learnharness/.next/standalone && "
            + "PORT=3777 HOSTNAME=127.0.0.1 node server.js'\n\n"
            + "Retrying automatically…");
        t.setTextColor(Color.rgb(200, 200, 205));
        t.setTextSize(15);
        t.setPadding(48, 0, 48, 32);
        errorBox.addView(t);
        Button retry = new Button(this);
        retry.setText("Retry now");
        retry.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) { load(); }
        });
        errorBox.addView(retry);

        root.addView(progress);
        root.addView(web);
        root.addView(errorBox, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);
        load();
    }

    private void load() {
        pageFailed = false;
        errorBox.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
        web.loadUrl(URL);
    }

    private void showError() {
        if (pageFailed) return;
        pageFailed = true;
        runOnUiThread(new Runnable() {
            public void run() {
                web.setVisibility(View.GONE);
                errorBox.setVisibility(View.VISIBLE);
                progress.setVisibility(View.GONE);
                web.postDelayed(new Runnable() {
                    public void run() {
                        if (pageFailed) {
                            retryBackoffMs = Math.min(retryBackoffMs * 2, 15000);
                            pageFailed = false;  // let the next error re-arm the loop
                            web.loadUrl(URL);
                        }
                    }
                }, retryBackoffMs);
            }
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, android.content.Intent data) {
        if (requestCode == 42 && fileUploadCallback != null) {
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                results = new Uri[]{ data.getData() };
            }
            fileUploadCallback.onReceiveValue(results);
            fileUploadCallback = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack(); else super.onBackPressed();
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
        // the server may have come up while we were away
        if (pageFailed) web.loadUrl(URL);
    }
}
