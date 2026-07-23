#!/usr/bin/env python3
"""Generate OAIPhone.xcodeproj/project.pbxproj (+ workspace + scheme) for the
O-AI Phone SwiftUI app, wiring Firebase (Core/Auth/Firestore) via SPM.

Deterministic 24-hex object ids are derived from stable string keys so re-running
produces a byte-identical project.
"""
import hashlib
import os

# Repo-relative: this file lives at mobile/OAIPhone/tools/, so the project root is
# its parent directory. Works on any machine (no hardcoded home path).
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROJ = os.path.join(ROOT, "OAIPhone.xcodeproj")

BUNDLE_ID = "com.oai.phone"
DEPLOYMENT_TARGET = "16.0"
FIREBASE_MIN = "11.0.0"

# Swift sources, in the on-disk layout (group path -> files)
APP_SOURCES = [
    "OAIPhoneApp.swift",
    "FirebaseBootstrap.swift",
    "FirebaseService.swift",
    "Models.swift",
    "DeviceIdentity.swift",
    "AppSettings.swift",
    "Theme.swift",
    "SpeechManager.swift",
    "NeuralTTS.swift",
    "OnDeviceLLM.swift",
    "DeviceActionExecutor.swift",
]
VIEW_SOURCES = [
    "Views/RootView.swift",
    "Views/SetupNeededView.swift",
    "Views/LoadingView.swift",
    "Views/LoginView.swift",
    "Views/ChatView.swift",
    "Views/VoiceChatView.swift",
    "Views/PCChatsView.swift",
    "Views/ModelsView.swift",
    "Views/DevicesView.swift",
]
RESOURCES = [
    "Assets.xcassets",
    "GoogleService-Info.plist",
]

FIREBASE_PRODUCTS = ["FirebaseAuth", "FirebaseCore", "FirebaseFirestore"]

_used = {}
def oid(key):
    """Stable 24-uppercase-hex id from a key, with collision guard."""
    h = hashlib.md5(key.encode()).hexdigest()[:24].upper()
    if h in _used and _used[h] != key:
        h = hashlib.md5((key + "#").encode()).hexdigest()[:24].upper()
    _used[h] = key
    return h

def file_type(path):
    if path.endswith(".swift"):   return "sourcecode.swift"
    if path.endswith(".plist"):   return "text.plist.xml"
    if path.endswith(".xcassets"):return "folder.assetcatalog"
    return "text"

# ---- id assignments -------------------------------------------------------
PROJECT      = oid("project")
MAIN_GROUP   = oid("mainGroup")
APP_GROUP    = oid("group:OAIPhone")
VIEWS_GROUP  = oid("group:Views")
PRODUCTS_GRP = oid("group:Products")
FRAMEWORKS_GRP = oid("group:Frameworks")
TARGET       = oid("target:OAIPhone")
PRODUCT_REF  = oid("product:OAIPhone.app")
SOURCES_PHASE   = oid("phase:sources")
FRAMEWORKS_PHASE= oid("phase:frameworks")
RESOURCES_PHASE = oid("phase:resources")
PROJ_CFG_LIST   = oid("cfglist:project")
TARGET_CFG_LIST = oid("cfglist:target")
PROJ_DEBUG   = oid("cfg:project:Debug")
PROJ_RELEASE = oid("cfg:project:Release")
TGT_DEBUG    = oid("cfg:target:Debug")
TGT_RELEASE  = oid("cfg:target:Release")
PKG_REF      = oid("pkg:firebase-ios-sdk")

all_sources = APP_SOURCES + VIEW_SOURCES
fileref = {p: oid("fileref:" + p) for p in all_sources + RESOURCES}
buildfile = {p: oid("buildfile:" + p) for p in all_sources + RESOURCES}
prod_dep = {p: oid("proddep:" + p) for p in FIREBASE_PRODUCTS}
prod_bf  = {p: oid("prodbf:" + p) for p in FIREBASE_PRODUCTS}

def basename(p): return p.split("/")[-1]

# ---- pbxproj sections -----------------------------------------------------
L = []
def w(s=""): L.append(s)

w("// !$*UTF8*$!")
w("{")
w("\tarchiveVersion = 1;")
w("\tclasses = {")
w("\t};")
w("\tobjectVersion = 56;")
w("\tobjects = {")

# PBXBuildFile
w("\n/* Begin PBXBuildFile section */")
for p in all_sources:
    w("\t\t%s /* %s in Sources */ = {isa = PBXBuildFile; fileRef = %s /* %s */; };"
      % (buildfile[p], basename(p), fileref[p], basename(p)))
for p in RESOURCES:
    w("\t\t%s /* %s in Resources */ = {isa = PBXBuildFile; fileRef = %s /* %s */; };"
      % (buildfile[p], basename(p), fileref[p], basename(p)))
for p in FIREBASE_PRODUCTS:
    w("\t\t%s /* %s in Frameworks */ = {isa = PBXBuildFile; productRef = %s /* %s */; };"
      % (prod_bf[p], p, prod_dep[p], p))
w("/* End PBXBuildFile section */")

# PBXFileReference
w("\n/* Begin PBXFileReference section */")
w("\t\t%s /* OAIPhone.app */ = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = OAIPhone.app; sourceTree = BUILT_PRODUCTS_DIR; };"
  % PRODUCT_REF)
for p in all_sources + RESOURCES:
    w("\t\t%s /* %s */ = {isa = PBXFileReference; lastKnownFileType = %s; path = %s; sourceTree = \"<group>\"; };"
      % (fileref[p], basename(p), file_type(p), basename(p)))
w("/* End PBXFileReference section */")

# PBXFrameworksBuildPhase
w("\n/* Begin PBXFrameworksBuildPhase section */")
w("\t\t%s /* Frameworks */ = {" % FRAMEWORKS_PHASE)
w("\t\t\tisa = PBXFrameworksBuildPhase;")
w("\t\t\tbuildActionMask = 2147483647;")
w("\t\t\tfiles = (")
for p in FIREBASE_PRODUCTS:
    w("\t\t\t\t%s /* %s in Frameworks */," % (prod_bf[p], p))
w("\t\t\t);")
w("\t\t\trunOnlyForDeploymentPostprocessing = 0;")
w("\t\t};")
w("/* End PBXFrameworksBuildPhase section */")

# PBXGroup
w("\n/* Begin PBXGroup section */")
# main
w("\t\t%s = {" % MAIN_GROUP)
w("\t\t\tisa = PBXGroup;")
w("\t\t\tchildren = (")
w("\t\t\t\t%s /* OAIPhone */," % APP_GROUP)
w("\t\t\t\t%s /* Frameworks */," % FRAMEWORKS_GRP)
w("\t\t\t\t%s /* Products */," % PRODUCTS_GRP)
w("\t\t\t);")
w("\t\t\tsourceTree = \"<group>\";")
w("\t\t};")
# OAIPhone group
w("\t\t%s /* OAIPhone */ = {" % APP_GROUP)
w("\t\t\tisa = PBXGroup;")
w("\t\t\tchildren = (")
for p in APP_SOURCES:
    w("\t\t\t\t%s /* %s */," % (fileref[p], basename(p)))
w("\t\t\t\t%s /* Views */," % VIEWS_GROUP)
for p in RESOURCES:
    w("\t\t\t\t%s /* %s */," % (fileref[p], basename(p)))
w("\t\t\t);")
w("\t\t\tpath = OAIPhone;")
w("\t\t\tsourceTree = \"<group>\";")
w("\t\t};")
# Views group
w("\t\t%s /* Views */ = {" % VIEWS_GROUP)
w("\t\t\tisa = PBXGroup;")
w("\t\t\tchildren = (")
for p in VIEW_SOURCES:
    w("\t\t\t\t%s /* %s */," % (fileref[p], basename(p)))
w("\t\t\t);")
w("\t\t\tpath = Views;")
w("\t\t\tsourceTree = \"<group>\";")
w("\t\t};")
# Frameworks group (empty placeholder)
w("\t\t%s /* Frameworks */ = {" % FRAMEWORKS_GRP)
w("\t\t\tisa = PBXGroup;")
w("\t\t\tchildren = (")
w("\t\t\t);")
w("\t\t\tname = Frameworks;")
w("\t\t\tsourceTree = \"<group>\";")
w("\t\t};")
# Products group
w("\t\t%s /* Products */ = {" % PRODUCTS_GRP)
w("\t\t\tisa = PBXGroup;")
w("\t\t\tchildren = (")
w("\t\t\t\t%s /* OAIPhone.app */," % PRODUCT_REF)
w("\t\t\t);")
w("\t\t\tname = Products;")
w("\t\t\tsourceTree = \"<group>\";")
w("\t\t};")
w("/* End PBXGroup section */")

# PBXNativeTarget
w("\n/* Begin PBXNativeTarget section */")
w("\t\t%s /* OAIPhone */ = {" % TARGET)
w("\t\t\tisa = PBXNativeTarget;")
w("\t\t\tbuildConfigurationList = %s /* Build configuration list for PBXNativeTarget \"OAIPhone\" */;" % TARGET_CFG_LIST)
w("\t\t\tbuildPhases = (")
w("\t\t\t\t%s /* Sources */," % SOURCES_PHASE)
w("\t\t\t\t%s /* Frameworks */," % FRAMEWORKS_PHASE)
w("\t\t\t\t%s /* Resources */," % RESOURCES_PHASE)
w("\t\t\t);")
w("\t\t\tbuildRules = (")
w("\t\t\t);")
w("\t\t\tdependencies = (")
w("\t\t\t);")
w("\t\t\tname = OAIPhone;")
w("\t\t\tpackageProductDependencies = (")
for p in FIREBASE_PRODUCTS:
    w("\t\t\t\t%s /* %s */," % (prod_dep[p], p))
w("\t\t\t);")
w("\t\t\tproductName = OAIPhone;")
w("\t\t\tproductReference = %s /* OAIPhone.app */;" % PRODUCT_REF)
w("\t\t\tproductType = \"com.apple.product-type.application\";")
w("\t\t};")
w("/* End PBXNativeTarget section */")

# PBXProject
w("\n/* Begin PBXProject section */")
w("\t\t%s /* Project object */ = {" % PROJECT)
w("\t\t\tisa = PBXProject;")
w("\t\t\tattributes = {")
w("\t\t\t\tBuildIndependentTargetsInParallel = 1;")
w("\t\t\t\tLastSwiftUpdateCheck = 2600;")
w("\t\t\t\tLastUpgradeCheck = 2600;")
w("\t\t\t\tTargetAttributes = {")
w("\t\t\t\t\t%s = {" % TARGET)
w("\t\t\t\t\t\tCreatedOnToolsVersion = 26.0;")
w("\t\t\t\t\t};")
w("\t\t\t\t};")
w("\t\t\t};")
w("\t\t\tbuildConfigurationList = %s /* Build configuration list for PBXProject \"OAIPhone\" */;" % PROJ_CFG_LIST)
w("\t\t\tcompatibilityVersion = \"Xcode 14.0\";")
w("\t\t\tdevelopmentRegion = en;")
w("\t\t\thasScannedForEncodings = 0;")
w("\t\t\tknownRegions = (")
w("\t\t\t\ten,")
w("\t\t\t\tBase,")
w("\t\t\t);")
w("\t\t\tmainGroup = %s;" % MAIN_GROUP)
w("\t\t\tpackageReferences = (")
w("\t\t\t\t%s /* XCRemoteSwiftPackageReference \"firebase-ios-sdk\" */," % PKG_REF)
w("\t\t\t);")
w("\t\t\tproductRefGroup = %s /* Products */;" % PRODUCTS_GRP)
w("\t\t\tprojectDirPath = \"\";")
w("\t\t\tprojectRoot = \"\";")
w("\t\t\ttargets = (")
w("\t\t\t\t%s /* OAIPhone */," % TARGET)
w("\t\t\t);")
w("\t\t};")
w("/* End PBXProject section */")

# PBXResourcesBuildPhase
w("\n/* Begin PBXResourcesBuildPhase section */")
w("\t\t%s /* Resources */ = {" % RESOURCES_PHASE)
w("\t\t\tisa = PBXResourcesBuildPhase;")
w("\t\t\tbuildActionMask = 2147483647;")
w("\t\t\tfiles = (")
for p in RESOURCES:
    w("\t\t\t\t%s /* %s in Resources */," % (buildfile[p], basename(p)))
w("\t\t\t);")
w("\t\t\trunOnlyForDeploymentPostprocessing = 0;")
w("\t\t};")
w("/* End PBXResourcesBuildPhase section */")

# PBXSourcesBuildPhase
w("\n/* Begin PBXSourcesBuildPhase section */")
w("\t\t%s /* Sources */ = {" % SOURCES_PHASE)
w("\t\t\tisa = PBXSourcesBuildPhase;")
w("\t\t\tbuildActionMask = 2147483647;")
w("\t\t\tfiles = (")
for p in all_sources:
    w("\t\t\t\t%s /* %s in Sources */," % (buildfile[p], basename(p)))
w("\t\t\t);")
w("\t\t\trunOnlyForDeploymentPostprocessing = 0;")
w("\t\t};")
w("/* End PBXSourcesBuildPhase section */")

# XCBuildConfiguration
def project_build_settings(is_debug):
    s = {
        "ALWAYS_SEARCH_USER_PATHS": "NO",
        "ASSETCATALOG_COMPILER_GENERATE_SWIFT_ASSET_SYMBOL_EXTENSIONS": "YES",
        "CLANG_ANALYZER_NONNULL": "YES",
        "CLANG_ENABLE_MODULES": "YES",
        "CLANG_ENABLE_OBJC_ARC": "YES",
        "CLANG_ENABLE_OBJC_WEAK": "YES",
        "COPY_PHASE_STRIP": "NO",
        "ENABLE_STRICT_OBJC_MSGSEND": "YES",
        "GCC_C_LANGUAGE_STANDARD": "gnu17",
        "GCC_NO_COMMON_BLOCKS": "YES",
        "IPHONEOS_DEPLOYMENT_TARGET": DEPLOYMENT_TARGET,
        "MTL_FAST_MATH": "YES",
        "SDKROOT": "iphoneos",
    }
    if is_debug:
        s.update({
            "DEBUG_INFORMATION_FORMAT": "dwarf",
            "ENABLE_TESTABILITY": "YES",
            "GCC_DYNAMIC_NO_PIC": "NO",
            "GCC_OPTIMIZATION_LEVEL": "0",
            "GCC_PREPROCESSOR_DEFINITIONS": "(\"DEBUG=1\", \"$(inherited)\",)",
            "MTL_ENABLE_DEBUG_INFO": "INCLUDE_SOURCE",
            "ONLY_ACTIVE_ARCH": "YES",
            "SWIFT_ACTIVE_COMPILATION_CONDITIONS": "DEBUG",
            "SWIFT_OPTIMIZATION_LEVEL": "-Onone",
        })
    else:
        s.update({
            "DEBUG_INFORMATION_FORMAT": "\"dwarf-with-dsym\"",
            "ENABLE_NS_ASSERTIONS": "NO",
            "MTL_ENABLE_DEBUG_INFO": "NO",
            "SWIFT_COMPILATION_MODE": "wholemodule",
            "VALIDATE_PRODUCT": "YES",
        })
    return s

def target_build_settings(is_debug):
    s = {
        "ASSETCATALOG_COMPILER_APPICON_NAME": "AppIcon",
        "ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME": "AccentColor",
        "CODE_SIGN_STYLE": "Automatic",
        "CURRENT_PROJECT_VERSION": "1",
        "ENABLE_PREVIEWS": "YES",
        "GENERATE_INFOPLIST_FILE": "YES",
        "INFOPLIST_KEY_NSMicrophoneUsageDescription": "\"O-AI uses the microphone for voice chat with your PC.\"",
        "INFOPLIST_KEY_NSSpeechRecognitionUsageDescription": "\"O-AI transcribes your speech on-device so you can talk to your PC.\"",
        "INFOPLIST_KEY_UIApplicationSceneManifest_Generation": "YES",
        "INFOPLIST_KEY_UIApplicationSupportsIndirectInputEvents": "YES",
        "INFOPLIST_KEY_UILaunchScreen_Generation": "YES",
        "INFOPLIST_KEY_UISupportedInterfaceOrientations_iPad": "\"UIInterfaceOrientationPortrait UIInterfaceOrientationPortraitUpsideDown UIInterfaceOrientationLandscapeLeft UIInterfaceOrientationLandscapeRight\"",
        "INFOPLIST_KEY_UISupportedInterfaceOrientations_iPhone": "\"UIInterfaceOrientationPortrait UIInterfaceOrientationLandscapeLeft UIInterfaceOrientationLandscapeRight\"",
        "IPHONEOS_DEPLOYMENT_TARGET": DEPLOYMENT_TARGET,
        "LD_RUNPATH_SEARCH_PATHS": "(\"$(inherited)\", \"@executable_path/Frameworks\",)",
        "MARKETING_VERSION": "1.0",
        "PRODUCT_BUNDLE_IDENTIFIER": BUNDLE_ID,
        "PRODUCT_NAME": "\"$(TARGET_NAME)\"",
        "SWIFT_EMIT_LOC_STRINGS": "YES",
        "SWIFT_VERSION": "5.0",
        "TARGETED_DEVICE_FAMILY": "\"1,2\"",
    }
    if is_debug:
        s["SWIFT_OPTIMIZATION_LEVEL"] = "-Onone"
    return s

def emit_config(cid, name, settings):
    w("\t\t%s /* %s */ = {" % (cid, name))
    w("\t\t\tisa = XCBuildConfiguration;")
    w("\t\t\tbuildSettings = {")
    for k in sorted(settings.keys()):
        w("\t\t\t\t%s = %s;" % (k, settings[k]))
    w("\t\t\t};")
    w("\t\t\tname = %s;" % name)
    w("\t\t};")

w("\n/* Begin XCBuildConfiguration section */")
emit_config(PROJ_DEBUG, "Debug", project_build_settings(True))
emit_config(PROJ_RELEASE, "Release", project_build_settings(False))
emit_config(TGT_DEBUG, "Debug", target_build_settings(True))
emit_config(TGT_RELEASE, "Release", target_build_settings(False))
w("/* End XCBuildConfiguration section */")

# XCConfigurationList
w("\n/* Begin XCConfigurationList section */")
w("\t\t%s /* Build configuration list for PBXProject \"OAIPhone\" */ = {" % PROJ_CFG_LIST)
w("\t\t\tisa = XCConfigurationList;")
w("\t\t\tbuildConfigurations = (")
w("\t\t\t\t%s /* Debug */," % PROJ_DEBUG)
w("\t\t\t\t%s /* Release */," % PROJ_RELEASE)
w("\t\t\t);")
w("\t\t\tdefaultConfigurationIsVisible = 0;")
w("\t\t\tdefaultConfigurationName = Release;")
w("\t\t};")
w("\t\t%s /* Build configuration list for PBXNativeTarget \"OAIPhone\" */ = {" % TARGET_CFG_LIST)
w("\t\t\tisa = XCConfigurationList;")
w("\t\t\tbuildConfigurations = (")
w("\t\t\t\t%s /* Debug */," % TGT_DEBUG)
w("\t\t\t\t%s /* Release */," % TGT_RELEASE)
w("\t\t\t);")
w("\t\t\tdefaultConfigurationIsVisible = 0;")
w("\t\t\tdefaultConfigurationName = Release;")
w("\t\t};")
w("/* End XCConfigurationList section */")

# XCRemoteSwiftPackageReference
w("\n/* Begin XCRemoteSwiftPackageReference section */")
w("\t\t%s /* XCRemoteSwiftPackageReference \"firebase-ios-sdk\" */ = {" % PKG_REF)
w("\t\t\tisa = XCRemoteSwiftPackageReference;")
w("\t\t\trepositoryURL = \"https://github.com/firebase/firebase-ios-sdk.git\";")
w("\t\t\trequirement = {")
w("\t\t\t\tkind = upToNextMajorVersion;")
w("\t\t\t\tminimumVersion = %s;" % FIREBASE_MIN)
w("\t\t\t};")
w("\t\t};")
w("/* End XCRemoteSwiftPackageReference section */")

# XCSwiftPackageProductDependency
w("\n/* Begin XCSwiftPackageProductDependency section */")
for p in FIREBASE_PRODUCTS:
    w("\t\t%s /* %s */ = {" % (prod_dep[p], p))
    w("\t\t\tisa = XCSwiftPackageProductDependency;")
    w("\t\t\tpackage = %s /* XCRemoteSwiftPackageReference \"firebase-ios-sdk\" */;" % PKG_REF)
    w("\t\t\tproductName = %s;" % p)
    w("\t\t};")
w("/* End XCSwiftPackageProductDependency section */")

w("\t};")
w("\trootObject = %s /* Project object */;" % PROJECT)
w("}")

os.makedirs(PROJ, exist_ok=True)
with open(os.path.join(PROJ, "project.pbxproj"), "w") as f:
    f.write("\n".join(L) + "\n")

# workspace
ws = os.path.join(PROJ, "project.xcworkspace")
os.makedirs(ws, exist_ok=True)
with open(os.path.join(ws, "contents.xcworkspacedata"), "w") as f:
    f.write(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
        "<Workspace\n   version = \"1.0\">\n"
        "   <FileRef\n      location = \"self:\">\n   </FileRef>\n"
        "</Workspace>\n")
os.makedirs(os.path.join(ws, "xcshareddata"), exist_ok=True)
with open(os.path.join(ws, "xcshareddata", "IDEWorkspaceChecks.plist"), "w") as f:
    f.write(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
        "<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n"
        "<plist version=\"1.0\">\n<dict>\n"
        "\t<key>IDEDidComputeMac32BitWarning</key>\n\t<true/>\n"
        "</dict>\n</plist>\n")

# shared scheme
schemes = os.path.join(PROJ, "xcshareddata", "xcschemes")
os.makedirs(schemes, exist_ok=True)
scheme = f"""<?xml version="1.0" encoding="UTF-8"?>
<Scheme
   LastUpgradeVersion = "2600"
   version = "1.7">
   <BuildAction
      parallelizeBuildables = "YES"
      buildImplicitDependencies = "YES">
      <BuildActionEntries>
         <BuildActionEntry
            buildForTesting = "YES"
            buildForRunning = "YES"
            buildForProfiling = "YES"
            buildForArchiving = "YES"
            buildForAnalyzing = "YES">
            <BuildableReference
               BuildableIdentifier = "primary"
               BlueprintIdentifier = "{TARGET}"
               BuildableName = "OAIPhone.app"
               BlueprintName = "OAIPhone"
               ReferencedContainer = "container:OAIPhone.xcodeproj">
            </BuildableReference>
         </BuildActionEntry>
      </BuildActionEntries>
   </BuildAction>
   <LaunchAction
      buildConfiguration = "Debug"
      selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB"
      selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB"
      launchStyle = "0"
      useCustomWorkingDirectory = "NO"
      ignoresPersistentStateOnLaunch = "NO"
      debugDocumentVersioning = "YES"
      debugServiceExtension = "internal"
      allowLocationSimulation = "YES">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
         <BuildableReference
            BuildableIdentifier = "primary"
            BlueprintIdentifier = "{TARGET}"
            BuildableName = "OAIPhone.app"
            BlueprintName = "OAIPhone"
            ReferencedContainer = "container:OAIPhone.xcodeproj">
         </BuildableReference>
      </BuildableProductRunnable>
   </LaunchAction>
</Scheme>
"""
with open(os.path.join(schemes, "OAIPhone.xcscheme"), "w") as f:
    f.write(scheme)

print("Wrote", os.path.join(PROJ, "project.pbxproj"))
print("Objects:", len(_used))
