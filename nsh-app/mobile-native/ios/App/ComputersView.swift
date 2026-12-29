import LocalAuthentication
import SwiftUI

struct ComputersView: View {
    @StateObject private var recent = RecentComputers()
    @AppStorage("deviceLock") private var deviceLock = false
    @State private var address = ""
    @State private var warning: LocalizedStringKey?
    @State private var scanning = false
    @State private var pending: Connection?
    @State private var current: Connection?
    @FocusState private var editing: Bool

    var body: some View {
        NavigationStack {
            if let current {
                DesktopView(link: current, store: recent.store(for: current))
                    .id(current.id)
                    .navigationTitle(current.origin)
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar { backButton }
            } else if scanning {
                QRScanner { payload in
                    scanning = false
                    if let payload { connect(payload) } else { warning = "scan.unavailable" }
                }
                .navigationTitle("scan")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { backButton }
            } else {
                computers
            }
        }
        .tint(.primary)
        .privacySensitive()
        .alert("lan.title", isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
               presenting: pending) { link in
            Button("connect", role: .destructive) { open(link) }
            Button("cancel", role: .cancel) {}
        } message: { link in
            Text(verbatim: link.origin + "\n\n" + String(localized: "lan.warning"))
        }
    }

    private var backButton: some ToolbarContent {
        ToolbarItem(placement: .navigationBarLeading) {
            Button {
                if let current { recent.finished(current) }
                current = nil
                scanning = false
            } label: {
                Label("computers", systemImage: "desktopcomputer").frame(minWidth: 44, minHeight: 44)
            }
        }
    }

    private var computers: some View {
        Form {
            Section {
                Button {
                    editing = false
                    address = ""
                    warning = nil
                    scanning = true
                } label: {
                    Label("scan", systemImage: "qrcode.viewfinder").font(.headline)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .foregroundStyle(Color(uiColor: .systemBackground))
                        .background(Color.primary, in: RoundedRectangle(cornerRadius: 8))
                }
                .buttonStyle(.plain)
                TextField("address", text: $address)
                    .keyboardType(.URL).autocorrectionDisabled().textInputAutocapitalization(.never)
                    .focused($editing).submitLabel(.go).onSubmit { connect(address) }
                    .frame(minHeight: 44)
                Button("connect") { connect(address) }.disabled(address.isEmpty)
                if let warning {
                    Label { Text(warning) } icon: { Image(systemName: "exclamationmark.triangle") }
                        .font(.footnote).foregroundStyle(.red)
                }
            } footer: {
                Text("address.help")
            }
            if !recent.origins.isEmpty {
                Section("recent") {
                    ForEach(recent.origins, id: \.self) { origin in
                        Button { connect(origin) } label: {
                            Label {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(verbatim: origin).font(.subheadline.monospaced()).multilineTextAlignment(.leading)
                                    if let loaded = recent.lastLoad[origin] {
                                        Text(loaded ? LocalizedStringKey("last.opened") : LocalizedStringKey("last.failed"))
                                            .font(.caption).foregroundColor(loaded ? .secondary : .red)
                                    }
                                }
                            } icon: {
                                Image(systemName: origin.hasPrefix("https:") ? "lock" : "lock.open")
                            }.frame(minHeight: 44)
                        }
                        .swipeActions(allowsFullSwipe: false) {
                            Button("remove", role: .destructive) { recent.remove(origin) }
                        }
                    }
                }
            }
            Section {
                Toggle("lock.setting", isOn: Binding(get: { deviceLock }, set: { enabled in
                    if enabled && !LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil) {
                        warning = "lock.unavailable"
                    } else {
                        deviceLock = enabled
                        warning = nil
                    }
                }))
            }
        }
        .navigationTitle(Text(verbatim: "PiDeck"))
        .navigationBarTitleDisplayMode(.inline)
    }

    private func connect(_ raw: String) {
        editing = false
        guard let link = Connection(raw) else { warning = "address.invalid"; return }
        warning = nil
        address = ""
        if link.requiresConfirmation { pending = link } else { open(link) }
    }

    private func open(_ link: Connection) {
        recent.remember(link)
        current = link
    }
}
