//
//  DevicesView.swift
//  O-AI Phone
//
//  Reads users/{uid}/devices — every device on the account (this phone + the PC).
//  Also lets the user rename this phone and sign out.
//

import SwiftUI

struct DevicesView: View {
    @EnvironmentObject private var service: FirebaseService
    @State private var nameDraft = ""
    @State private var editingName = false

    var body: some View {
        NavigationStack {
            List {
                thisDeviceSection
                pcSection
                otherDevicesSection
                accountSection
            }
            .navigationTitle("Devices")
            .onAppear { nameDraft = AppSettings.deviceName }
        }
    }

    // MARK: This device

    private var thisDeviceSection: some View {
        Section("This device") {
            HStack {
                onlineDot(true)
                VStack(alignment: .leading, spacing: 2) {
                    if editingName {
                        TextField("Device name", text: $nameDraft)
                            .textInputAutocapitalization(.words)
                    } else {
                        Text(AppSettings.deviceName).font(.body.weight(.medium))
                    }
                    Text("ios · \(DeviceIdentity.appVersion)")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Button(editingName ? "Save" : "Rename") {
                    if editingName {
                        service.updateDeviceName(nameDraft)
                    }
                    editingName.toggle()
                }
                .font(.subheadline)
            }
            Text(service.thisDeviceId)
                .font(.caption2.monospaced())
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
        }
    }

    // MARK: PC

    private var pcSection: some View {
        Section("PC") {
            NavigationLink {
                ModelsView()
            } label: {
                HStack {
                    Image(systemName: "cpu").foregroundStyle(OAITheme.violet).frame(width: 24)
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Models").font(.body.weight(.medium))
                        Text(service.models.loadedName.isEmpty
                             ? "\(service.models.installed.count) installed"
                             : "Loaded: \(service.models.loadedName)")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        }
    }

    // MARK: Other devices

    private var otherDevicesSection: some View {
        Section("On this account") {
            let others = service.devices.filter { $0.id != service.thisDeviceId }
            if others.isEmpty {
                Text("No other devices yet. Sign into O-AI on your PC with this same account and turn on the Phone link.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            } else {
                ForEach(others) { device in
                    DeviceRow(device: device)
                }
            }
        }
    }

    // MARK: Account

    private var accountSection: some View {
        Section("Account") {
            if let email = service.user?.email {
                LabeledContent("Signed in as", value: email)
                    .font(.subheadline)
            }
            Button(role: .destructive) {
                service.signOut()
            } label: {
                Label("Sign out", systemImage: "rectangle.portrait.and.arrow.right")
            }
        }
    }

    private func onlineDot(_ online: Bool) -> some View {
        Circle()
            .fill(online ? Color.green : Color.gray.opacity(0.5))
            .frame(width: 10, height: 10)
    }
}

private struct DeviceRow: View {
    let device: DeviceInfo

    var body: some View {
        HStack(spacing: 12) {
            Circle()
                .fill(device.online ? Color.green : Color.gray.opacity(0.5))
                .frame(width: 10, height: 10)
            Image(systemName: device.isDesktop ? "desktopcomputer" : "iphone")
                .foregroundStyle(.secondary)
                .frame(width: 24)
            VStack(alignment: .leading, spacing: 2) {
                Text(device.name).font(.body.weight(.medium))
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Text(device.online ? "online" : "offline")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(device.online ? .green : .secondary)
        }
        .padding(.vertical, 2)
    }

    private var subtitle: String {
        var parts = ["\(device.type) · \(device.platform)"]
        if !device.appVersion.isEmpty { parts.append("v\(device.appVersion)") }
        if !device.online {
            parts.append("seen \(device.lastSeen.formatted(.relative(presentation: .named)))")
        }
        return parts.joined(separator: "  ·  ")
    }
}
