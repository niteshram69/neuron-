#!/usr/bin/env bash

# Source this file from a terminal before using the project-local Android SDK.
export ANDROID_SDK_ROOT="/home/niteshram/Android/Sdk"
export ANDROID_HOME="$ANDROID_SDK_ROOT"
export JAVA_HOME="/home/niteshram/.local/neuron-jdk-17"
export PATH="$JAVA_HOME/bin:$ANDROID_SDK_ROOT/cmdline-tools/latest/bin:$ANDROID_SDK_ROOT/emulator:$ANDROID_SDK_ROOT/platform-tools:$PATH"

