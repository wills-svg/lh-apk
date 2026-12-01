package com.termux.lh;

import android.app.Activity;
import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.TextView;

public class MainActivity extends Activity {
    private static final String URL = "http://127.0.0.1:3777/";
    private WebView web;
    private LinearLayout errorBox;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.rgb(18, 18, 20));

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                String u = req.getUrl().toString();
                // keep everything except the local app out of the shell
                return !(u.startsWith("http://127.0.0.1:3777") || u.startsWith("http://localhost:3777"));
            }
            @Override
            public void onReceivedError(WebView v, int code, String desc, String failingUrl) {
                showError();
            }
        });

        errorBox = new LinearLayout(this);
        errorBox.setOrientation(LinearLayout.VERTICAL);
        errorBox.setGravity(android.view.Gravity.CENTER);
        TextView t = new TextView(this);
        t.setText("LearnHarness server not reachable.\n\nStart it in Termux:\n  tmux new -d -s lhserve 'cd ~/learnharness/.next/standalone && PORT=3777 HOSTNAME=127.0.0.1 node server.js'\n\nThen tap to retry.");
        t.setTextColor(Color.rgb(200, 200, 205));
        t.setPadding(48, 0, 48, 0);
        errorBox.addView(t);
        errorBox.setOnClickListener(new View.OnClickListener() {
            public void onClick(View v) { load(); }
        });
        errorBox.setVisibility(View.GONE);

        root.addView(web, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        root.addView(errorBox, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);
        load();
    }

    private void load() {
        errorBox.setVisibility(View.GONE);
        web.setVisibility(View.VISIBLE);
        web.loadUrl(URL);
    }

    private void showError() {
        runOnUiThread(new Runnable() {
            public void run() {
                web.setVisibility(View.GONE);
                errorBox.setVisibility(View.VISIBLE);
            }
        });
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack(); else super.onBackPressed();
    }
}
