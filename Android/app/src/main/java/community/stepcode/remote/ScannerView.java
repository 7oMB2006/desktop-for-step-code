package community.stepcode.remote;

import android.content.Context;
import android.graphics.Color;
import android.view.Gravity;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.google.zxing.BarcodeFormat;
import com.journeyapps.barcodescanner.CameraPreview;
import com.journeyapps.barcodescanner.DecoratedBarcodeView;
import com.journeyapps.barcodescanner.DefaultDecoderFactory;
import java.util.Collections;
import java.util.function.Consumer;

final class ScannerView extends FrameLayout {
    private final DecoratedBarcodeView preview;
    private final Consumer<String> found;

    ScannerView(Context context, Consumer<String> found, Runnable cancel, Runnable failed) {
        super(context);
        this.found = found;
        setBackgroundColor(Color.BLACK);
        preview = new DecoratedBarcodeView(context);
        preview.setStatusText(context.getString(R.string.scan));
        preview.getBarcodeView().setDecoderFactory(new DefaultDecoderFactory(Collections.singleton(BarcodeFormat.QR_CODE)));
        setSaveFromParentEnabled(false);
        preview.getBarcodeView().addStateListener(new CameraPreview.StateListener() {
            @Override public void previewSized() {}
            @Override public void previewStarted() {}
            @Override public void previewStopped() {}
            @Override public void cameraClosed() {}
            @Override public void cameraError(Exception error) { post(() -> { if (isAttachedToWindow()) failed.run(); }); }
        });
        addView(preview, new FrameLayout.LayoutParams(-1, -1));
        ImageButton close = new ImageButton(context);
        close.setImageResource(R.drawable.ic_back);
        close.setColorFilter(Color.WHITE);
        close.setBackgroundResource(android.R.drawable.btn_default);
        close.setContentDescription(context.getText(R.string.back));
        close.setTooltipText(context.getText(R.string.back));
        close.setOnClickListener(view -> cancel.run());
        int size = Math.round(48 * getResources().getDisplayMetrics().density);
        addView(close, new FrameLayout.LayoutParams(size, size, Gravity.TOP | Gravity.START));
        ViewCompat.setOnApplyWindowInsetsListener(this, (view, insets) -> {
            var safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
            return insets;
        });
    }

    void resume() {
        preview.decodeSingle(result -> { if (isAttachedToWindow()) found.accept(result.getText()); });
        preview.resume();
    }

    void pause() {
        preview.getBarcodeView().stopDecoding();
        preview.pause();
    }
}
