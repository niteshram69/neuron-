package com.neuron.fitness.wear

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build

/** Runtime consent is requested by the visible Activity, never by the recorder. */
object WearPermissions {
    const val READ_HEART_RATE = "android.permission.health.READ_HEART_RATE"

    fun required(context: Context): List<String> = buildList {
        add(Manifest.permission.ACTIVITY_RECOGNITION)
        add(if (Build.VERSION.SDK_INT >= 36) READ_HEART_RATE else Manifest.permission.BODY_SENSORS)
        add(Manifest.permission.ACCESS_COARSE_LOCATION)
        add(Manifest.permission.ACCESS_FINE_LOCATION)
        if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
    }.filterNot { granted(context, it) }

    fun granted(context: Context, permission: String): Boolean =
        context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

    fun hasActivity(context: Context): Boolean = granted(context, Manifest.permission.ACTIVITY_RECOGNITION)
    fun hasHeartRate(context: Context): Boolean = granted(
        context, if (Build.VERSION.SDK_INT >= 36) READ_HEART_RATE else Manifest.permission.BODY_SENSORS,
    )
    fun hasLocation(context: Context): Boolean = granted(context, Manifest.permission.ACCESS_FINE_LOCATION)
}
