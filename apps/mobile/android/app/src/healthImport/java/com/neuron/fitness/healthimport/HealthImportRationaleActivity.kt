package com.neuron.fitness.healthimport

import android.app.Activity
import android.os.Bundle
import android.widget.TextView
import com.neuron.fitness.R

/**
 * Privacy rationale required by the healthImport manifest contract.
 *
 * There is deliberately no permission request or data access here. Import stays
 * disabled until a future explicit in-app consent flow is implemented.
 */
class HealthImportRationaleActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    title = getString(R.string.health_import_rationale_title)
    val padding = (24 * resources.displayMetrics.density).toInt()
    setContentView(
      TextView(this).apply {
        setText(R.string.health_import_rationale_body)
        setPadding(padding, padding, padding, padding)
        textSize = 18f
      },
    )
  }
}
