import LocalAuthentication
import SwiftUI

struct ComputersView: View {
    @StateObject private var recent = RecentComputers()
    @AppStorage("deviceLock") private var deviceLock = false
    @State private var address = ""
    @State private var warning: LocalizedStringKey?
    @State private var scanning = false
    @State private var confirmLANCheck = false
    @State private var naming: String?
    @State private var draftName = ""
    @State private var pending: Connection?
    @State private var current: Connection?
    @FocusState private var editing: Bool

    var body: some View {
        NavigationStack {
            if let current {
                DesktopView(link: current, store: recent.store(for: current)) { connect(current.origin) }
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
                Section {
                    refreshButton
                    ForEach(recent.origins, id: \.self) { origin in
                        computer(origin)
                    }
                } header: {
                    Text("recent")
                } footer: {
                    Text("check.help")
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
        .sheet(isPresented: Binding(get: { naming != nil }, set: { if !$0 { naming = nil } }),
               onDismiss: { draftName = "" }) {
            if let origin = naming { nameEditor(origin) }
        }
        .onDisappear { recent.cancelRefresh() }
        .onReceive(NotificationCenter.default.publisher(for: UIScene.didEnterBackgroundNotification)) { _ in
            confirmLANCheck = false
            naming = nil
            draftName = ""
            recent.cancelRefresh()
        }
    }

    private func nameEditor(_ origin: String) -> some View {
        let name = RecentComputers.cleanName(draftName)
        return NavigationStack {
            Form {
                Section {
                    Text(verbatim: origin).font(.subheadline.monospaced()).fixedSize(horizontal: false, vertical: true)
                    TextField("name.placeholder", text: $draftName, axis: .vertical)
                        .lineLimit(1...3).autocorrectionDisabled().textInputAutocapitalization(.never).frame(minHeight: 44)
                } footer: {
                    Text("name.help")
                }
                if recent.names[origin] != nil {
                    Button("name.clear") {
                        recent.rename(origin, to: "")
                        naming = nil
                    }.frame(minHeight: 44)
                }
            }
            .navigationTitle("name.rename")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("cancel") { naming = nil }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("name.save") {
                        recent.rename(origin, to: draftName)
                        naming = nil
                    }.disabled(name == nil || name == (recent.names[origin] ?? ""))
                }
            }
        }.privacySensitive()
    }

    @ViewBuilder private var refreshButton: some View {
        if recent.checking.isEmpty {
            Button {
                editing = false
                if recent.origins.contains(where: { $0.hasPrefix("http:") }) {
                    confirmLANCheck = true
                } else {
                    recent.refresh(includeLAN: false)
                }
            } label: {
                Label(recent.coolingDown ? LocalizedStringKey("check.wait") : LocalizedStringKey("check.refresh"),
                      systemImage: "arrow.clockwise").frame(minHeight: 44)
            }
            .disabled(recent.coolingDown)
            .alert("check.lan.title", isPresented: $confirmLANCheck) {
                if recent.origins.contains(where: { $0.hasPrefix("https:") }) {
                    Button("check.secure") { recent.refresh(includeLAN: false) }
                }
                Button("check.all", role: .destructive) { recent.refresh(includeLAN: true) }
                Button("cancel", role: .cancel) {}
            } message: {
                Text("check.lan.warning")
            }
        } else {
            Button { recent.cancelRefresh() } label: {
                HStack(spacing: 8) {
                    ProgressView()
                    Text("check.cancel")
                }.frame(minHeight: 44)
            }
        }
    }

    private func computer(_ origin: String) -> some View {
        Button { connect(origin) } label: {
            Label {
                VStack(alignment: .leading, spacing: 4) {
                    if let name = recent.names[origin] {
                        Text(verbatim: name).font(.headline).fixedSize(horizontal: false, vertical: true)
                    }
                    Text(verbatim: origin).font(.subheadline.monospaced()).fixedSize(horizontal: false, vertical: true)
                    checkStatus(origin).font(.caption).foregroundStyle(.secondary)
                    if let loaded = recent.lastLoad[origin] {
                        Text(loaded ? LocalizedStringKey("last.opened") : LocalizedStringKey("last.failed"))
                            .font(.caption).foregroundColor(loaded ? .secondary : .red)
                    }
                    Text(recent.lastLoad[origin] == false ? LocalizedStringKey("retry") : LocalizedStringKey("reconnect"))
                        .font(.subheadline.weight(.medium))
                }.multilineTextAlignment(.leading)
            } icon: {
                Image(systemName: origin.hasPrefix("https:") ? "lock" : "lock.open")
            }.frame(minHeight: 44)
        }
        .swipeActions(allowsFullSwipe: false) {
            Button("remove", role: .destructive) { recent.remove(origin) }
            Button("name.rename") {
                editing = false
                draftName = recent.names[origin] ?? ""
                naming = origin
            }.tint(.secondary)
        }
    }

    @ViewBuilder private func checkStatus(_ origin: String) -> some View {
        if recent.checking.contains(origin) {
            Text("check.running")
        } else if let check = recent.checks[origin] {
            let time = check.date.formatted(date: .abbreviated, time: .standard)
            switch check.result {
            case .online: Text("check.online \(time)")
            case .unverified: Text("check.unverified \(time)")
            case .unreachable: Text("check.unreachable \(time)")
            }
        } else {
            Text("check.none")
        }
    }

    private func connect(_ raw: String) {
        editing = false
        guard let link = Connection(raw) else { warning = "address.invalid"; return }
        recent.cancelRefresh()
        warning = nil
        address = ""
        if link.requiresConfirmation { pending = link } else { open(link) }
    }

    private func open(_ link: Connection) {
        recent.remember(link)
        current = link
    }
}
