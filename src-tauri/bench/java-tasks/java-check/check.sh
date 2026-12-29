#!/bin/sh
set -eu
git diff --exit-code HEAD -- . ':!billing/src/main/java/shop/Price.java'
mvn -o -B -ntp clean verify
