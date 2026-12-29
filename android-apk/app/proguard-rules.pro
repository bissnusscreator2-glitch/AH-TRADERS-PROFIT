-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod
-keepclassmembers class com.ahtraders.ahtrading.** { *; }
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-dontwarn android.webkit.**
-dontwarn androidx.webkit.**
