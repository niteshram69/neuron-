package com.neuron.fitness.wear

import android.content.Context

/** Owner-authored zone limits stay on the watch and are never inferred from age or GPS. */
class WatchAnalyticsPreferences(context: Context) {
    private val preferences = context.applicationContext.getSharedPreferences("watch-analytics", Context.MODE_PRIVATE)

    fun loadZoneUpperBoundsBpm(): List<Int> {
        val encoded = preferences.getString("zone-upper-bounds-v1", null) ?: return emptyList()
        return runCatching {
            encoded.split(',').map { it.toInt() }.also(WatchAnalytics::validateZoneUpperBounds)
        }.getOrDefault(emptyList())
    }

    fun saveZoneUpperBoundsBpm(bounds: List<Int>) {
        WatchAnalytics.validateZoneUpperBounds(bounds)
        val editor = preferences.edit()
        if (bounds.isEmpty()) editor.remove("zone-upper-bounds-v1")
        else editor.putString("zone-upper-bounds-v1", bounds.joinToString(","))
        check(editor.commit()) { "Zone limits could not be saved. Try again." }
    }
}
