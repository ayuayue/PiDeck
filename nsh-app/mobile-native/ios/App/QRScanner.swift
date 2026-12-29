import AVFoundation
import SwiftUI
import VisionKit

/// VisionKit never receives camera access until the user taps Scan.
struct QRScanner: View {
    let finish: (String?) -> Void
    @State private var ready = false

    var body: some View {
        Group {
            if ready {
                ScannerController(finish: finish)
            } else {
                ProgressView()
            }
        }
        .task {
            guard DataScannerViewController.isSupported else { finish(nil); return }
            let allowed = await AVCaptureDevice.requestAccess(for: .video)
            guard !Task.isCancelled else { return }
            guard allowed, DataScannerViewController.isAvailable else { finish(nil); return }
            ready = true
        }
    }
}

private struct ScannerController: UIViewControllerRepresentable {
    let finish: (String?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(finish) }

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])],
                                                recognizesMultipleItems: false)
        let coordinator = context.coordinator
        scanner.delegate = coordinator
        DispatchQueue.main.async {
            guard scanner.delegate != nil else { return }
            do { try scanner.startScanning() } catch { coordinator.complete(scanner, nil) }
        }
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {}

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) {
        scanner.delegate = nil
        scanner.stopScanning()
    }

    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        private let finish: (String?) -> Void
        init(_ finish: @escaping (String?) -> Void) { self.finish = finish }

        func dataScanner(_ scanner: DataScannerViewController, didAdd addedItems: [RecognizedItem],
                         allItems: [RecognizedItem]) {
            for case .barcode(let barcode) in addedItems {
                complete(scanner, barcode.payloadStringValue)
                return
            }
        }

        func dataScanner(_ scanner: DataScannerViewController,
                         becameUnavailableWithError error: DataScannerViewController.ScanningUnavailable) {
            complete(scanner, nil)
        }

        func complete(_ scanner: DataScannerViewController, _ value: String?) {
            guard scanner.delegate != nil else { return }
            scanner.delegate = nil
            scanner.stopScanning()
            finish(value)
        }
    }
}
