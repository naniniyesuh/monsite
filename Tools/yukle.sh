#!/bin/zsh
# UpSite'ı arşivler, Xcode'daki Apple hesabıyla imzalar ve API anahtarıyla App Store Connect'e yükler (incelemeye göndermez).
# API anahtarı App Manager yetkili olduğu için bulutta imzalayamaz: Xcode > Settings > Accounts'ta oturum açık olmalı.
# Anahtar dosyası: ~/.appstoreconnect/private_keys/AuthKey_<KEY_ID>.p8
# Kullanım: Tools/yukle.sh <KEY_ID> <ISSUER_ID>        ARSIV=var → hazır arşivi kullanır (yeniden derlemez)
# Not: dışa aktarmada API anahtarı verilmez; verilirse Xcode bulut imzalamaya geçer ve App Manager anahtarıyla başarısız olur.
set -e
cd "$(dirname "$0")/.."
KEY=${1:?KEY_ID gerekli}; ISS=${2:?ISSUER_ID gerekli}
P8=~/.appstoreconnect/private_keys/AuthKey_$KEY.p8
[[ -f $P8 ]] || { echo "Anahtar bulunamadı: $P8"; exit 1; }
A=build/UpSite.xcarchive; rm -rf build/export; mkdir -p build
echo "Sürüm: $(xcodebuild -project UpSite.xcodeproj -showBuildSettings -target UpSite 2>/dev/null | awk '/MARKETING_VERSION|CURRENT_PROJECT_VERSION/ {printf "%s ", $3}')"
if [[ $ARSIV != var || ! -d $A ]]; then
  rm -rf $A
  xcodebuild archive -project UpSite.xcodeproj -scheme UpSite -destination 'generic/platform=iOS' -archivePath $A -allowProvisioningUpdates \
    -authenticationKeyID $KEY -authenticationKeyIssuerID $ISS -authenticationKeyPath $P8 -quiet
fi
cat > build/export.plist <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>method</key><string>app-store-connect</string><key>destination</key><string>export</string><key>teamID</key><string>5CB9V6B37M</string><key>signingStyle</key><string>automatic</string><key>manageAppVersionAndBuildNumber</key><false/></dict></plist>
P
xcodebuild -exportArchive -archivePath $A -exportOptionsPlist build/export.plist -exportPath build/export -allowProvisioningUpdates
xcrun altool --upload-app -f build/export/UpSite.ipa -t ios --apiKey $KEY --apiIssuer $ISS
echo YUKLENDI
