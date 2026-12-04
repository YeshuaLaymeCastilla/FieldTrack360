package org.fieldtrack.mobile;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;
import java.util.UUID;

public final class CaptureFiles extends ContentProvider {
    static Uri create(Context context) {
        File directory=directory(context);
        if (!directory.exists() && !directory.mkdirs()) throw new IllegalStateException("Cámara no disponible.");
        long expire=System.currentTimeMillis()-86400000L;
        File[] older=directory.listFiles(file -> file.lastModified()<expire);
        if (older!=null) for (File file:older) file.delete();
        return new Uri.Builder().scheme("content").authority(context.getPackageName()+".captures")
                .appendPath(UUID.randomUUID()+".jpg").build();
    }

    private static File directory(Context context) { return new File(context.getCacheDir(),"evidence"); }

    private File file(Uri uri) {
        String name=uri.getLastPathSegment();
        if (uri.getPathSegments().size()!=1 || name==null || !name.matches("[a-f0-9-]{36}\\.jpg"))
            throw new IllegalArgumentException("Foto no disponible.");
        return new File(directory(getContext()),name);
    }

    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return "image/jpeg"; }

    @Override public ParcelFileDescriptor openFile(Uri uri,String mode) throws FileNotFoundException {
        return ParcelFileDescriptor.open(file(uri),ParcelFileDescriptor.parseMode(mode));
    }

    @Override public Cursor query(Uri uri,String[] projection,String selection,String[] args,String order) {
        File photo=file(uri);
        String[] columns=projection==null ? new String[]{OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE} : projection;
        MatrixCursor result=new MatrixCursor(columns,1);
        var row=result.newRow();
        for (String column:columns) {
            if (OpenableColumns.DISPLAY_NAME.equals(column)) row.add("evidencia.jpg");
            else if (OpenableColumns.SIZE.equals(column)) row.add(photo.length());
            else row.add(null);
        }
        return result;
    }

    @Override public int delete(Uri uri,String selection,String[] args) { return file(uri).delete()?1:0; }
    @Override public Uri insert(Uri uri,ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri,ContentValues values,String selection,String[] args) { throw new UnsupportedOperationException(); }
}
