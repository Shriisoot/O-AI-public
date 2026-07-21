//
//  ModelsView.swift
//  O-AI Phone
//
//  Lists the models installed on the PC (published to users/{uid}/models/state) and
//  lets you switch which one is loaded. Tapping a model writes a pcCommands doc; the
//  PC loads it and re-publishes its state, which flips the checkmark here.
//

import SwiftUI

struct ModelsView: View {
    @EnvironmentObject private var service: FirebaseService
    @State private var switching: String?      // path we just asked the PC to load

    var body: some View {
        List {
            Section {
                if service.models.installed.isEmpty {
                    Text("No models reported yet. Your PC publishes its model list when it's online with Phone link on.")
                        .font(.footnote).foregroundStyle(.secondary)
                } else {
                    ForEach(service.models.installed) { model in
                        row(model)
                    }
                }
            } header: {
                Text("PC models")
            } footer: {
                if !service.models.loadedName.isEmpty {
                    Text("Currently loaded: \(service.models.loadedName)")
                }
            }
        }
        .navigationTitle("Models")
        .onChange(of: service.models.loadedPath) { _ in switching = nil }   // PC confirmed a switch
    }

    private func row(_ model: ModelInfo) -> some View {
        let isLoaded = service.models.isLoaded(model)
        let isSwitching = switching == model.path
        return Button {
            guard !isLoaded else { return }
            switching = model.path
            service.requestModelSwitch(to: model)
        } label: {
            HStack(spacing: 12) {
                Image(systemName: isLoaded ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(isLoaded ? OAITheme.violet : .secondary)
                VStack(alignment: .leading, spacing: 2) {
                    Text(model.displayName).font(.body.weight(.medium)).foregroundStyle(.primary)
                    Text(model.sizeLabel).font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                if isSwitching && !isLoaded {
                    ProgressView()
                } else if isLoaded {
                    Text("Loaded").font(.caption2.weight(.bold)).foregroundStyle(OAITheme.violet)
                }
            }
        }
        .disabled(isLoaded)
    }
}
