# Health Services and coroutines ship their own consumer rules. Manifest entry
# points are retained by AGP. Neuron's JSON codecs use explicit field names and
# do not reflect on its data classes; no application-wide keep rule is needed.
-keepattributes SourceFile,LineNumberTable

# Guava 32.0.1-android lacks the newer embedded consumer rules. Its atomic future
# helpers locate these fields by name. Keep this reflection boundary only.
# https://github.com/google/guava/blob/v32.0.1/guava/src/com/google/common/util/concurrent/AbstractFuture.java
-keepclassmembers class com.google.common.util.concurrent.AbstractFuture** {
    *** waiters;
    *** value;
    *** listeners;
    *** thread;
    *** next;
}
-keep,allowshrinking,allowobfuscation class com.google.common.util.concurrent.AbstractFuture** {
    <fields>;
}
# https://github.com/google/guava/blob/v32.0.1/guava/src/com/google/common/util/concurrent/AggregateFutureState.java
-keepclassmembers class com.google.common.util.concurrent.AggregateFutureState {
    *** remaining;
    *** seenExceptions;
}
