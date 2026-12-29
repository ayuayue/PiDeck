package app.pideck.remote;

import android.content.ClipData;
import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.concurrent.ConcurrentHashMap;

/** Private provider. Only live captures have entries, and no path is derived from a request. */
public final class CameraPhoto extends ContentProvider {
    private static final int GRANTS = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
    private static final ConcurrentHashMap<Uri, Output> live = new ConcurrentHashMap<>();

    static final class Output {
        private final File file;
        final Uri uri;
        private boolean writing = true;

        Output(Context context) throws IOException {
            File dir = directory(context);
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException();
            file = File.createTempFile("capture-", ".jpg", dir);
            uri = new Uri.Builder().scheme("content").authority(context.getPackageName() + ".photos")
                    .appendPath(file.getName()).build();
            live.put(uri, this);
        }

        Intent intent() {
            Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, uri).addFlags(GRANTS);
            intent.setClipData(ClipData.newRawUri("photo", uri));
            return intent;
        }

        synchronized ParcelFileDescriptor open(String mode) throws FileNotFoundException {
            int flags = ParcelFileDescriptor.parseMode(mode);
            if (!writing && flags != ParcelFileDescriptor.MODE_READ_ONLY) throw new FileNotFoundException();
            return ParcelFileDescriptor.open(file, flags & ~ParcelFileDescriptor.MODE_CREATE);
        }

        synchronized void seal(Context context) {
            if (!writing) return;
            writing = false;
            context.revokeUriPermission(uri, GRANTS);
        }

        boolean valid() {
            if (file.length() == 0 || file.length() > 32L * 1024 * 1024) return false;
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            try (FileInputStream input = new FileInputStream(file)) {
                BitmapFactory.decodeStream(input, null, bounds);
                return "image/jpeg".equals(bounds.outMimeType) && bounds.outWidth > 0 && bounds.outHeight > 0;
            } catch (IOException e) {
                return false;
            }
        }

        void discard(Context context) {
            seal(context);
            live.remove(uri);
            file.delete();
        }
    }

    private static File directory(Context context) { return new File(context.getCacheDir(), "photos"); }

    // A killed process loses the WebView and its callbacks. Never remove another live Activity's drafts.
    static void cleanOnLaunch(Context context) {
        File[] files = directory(context).listFiles();
        if (files == null) return;
        for (File file : files) {
            if (file.getName().startsWith("capture-") && live.values().stream().noneMatch(out -> out.file.equals(file))) file.delete();
        }
    }

    @Override public boolean onCreate() { return true; }

    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        Output output = live.get(uri);
        if (output == null) throw new FileNotFoundException();
        return output.open(mode);
    }

    @Override public String getType(Uri uri) { return live.containsKey(uri) ? "image/jpeg" : null; }

    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sort) {
        Output output = live.get(uri);
        if (output == null) return null;
        if (projection == null) projection = new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        MatrixCursor cursor = new MatrixCursor(projection, 1);
        MatrixCursor.RowBuilder row = cursor.newRow();
        for (String column : projection) {
            if (OpenableColumns.DISPLAY_NAME.equals(column)) row.add(output.file.getName());
            else if (OpenableColumns.SIZE.equals(column)) row.add(output.file.length());
            else row.add(null);
        }
        return cursor;
    }

    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String where, String[] args) { return 0; }
    @Override public int delete(Uri uri, String where, String[] args) { return 0; }
}
