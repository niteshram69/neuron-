package com.neuron.fitness.healthimport

import java.time.Instant
import java.time.temporal.ChronoUnit

/**
 * Deliberately conservative bounds for a preview-only read.
 *
 * Health Connect's normal third-party read window is limited to recent data
 * unless a separate history grant is requested. This bridge never requests
 * that broader grant, and callers cannot ask it for an unbounded record list.
 */
object HealthImportPreviewPolicy {
  const val RECENT_WINDOW_DAYS = 30L
  const val DEFAULT_PREVIEW_LIMIT = 25
  const val MAX_PREVIEW_LIMIT = 100

  fun boundedPreviewLimit(requested: Double?): Int {
    if (requested == null || !requested.isFinite()) return DEFAULT_PREVIEW_LIMIT
    return requested.toInt().coerceIn(1, MAX_PREVIEW_LIMIT)
  }

  fun recentWindowStart(now: Instant): Instant =
    now.minus(RECENT_WINDOW_DAYS, ChronoUnit.DAYS)
}
