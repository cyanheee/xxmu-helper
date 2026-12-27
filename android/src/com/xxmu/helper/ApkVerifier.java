package com.xxmu.helper;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;
import java.io.File;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Set;

final class ApkVerifier {
    static void verify(Context context, File archive) throws Exception {
        PackageManager pm = context.getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo candidate = pm.getPackageArchiveInfo(archive.getPath(), flags);
        if (candidate == null || !context.getPackageName().equals(candidate.packageName)) {
            throw new SecurityException("校验失败：安装包无效或包名不匹配");
        }
        Set<String> expected = fingerprints(pm.getPackageInfo(context.getPackageName(), flags));
        if (expected.isEmpty() || !expected.equals(fingerprints(candidate))) {
            throw new SecurityException("校验失败：签名与当前应用不一致");
        }
    }

    private static Set<String> fingerprints(PackageInfo info) throws Exception {
        Set<String> result = new HashSet<>();
        Signature[] signatures = Build.VERSION.SDK_INT >= 28
                ? (info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners()) : info.signatures;
        if (signatures == null) return result;
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        for (Signature s : signatures) result.add(java.util.Arrays.toString(digest.digest(s.toByteArray())));
        return result;
    }
}
