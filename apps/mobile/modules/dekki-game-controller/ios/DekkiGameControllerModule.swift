import ExpoModulesCore
import GameController

/// Reports game controller presses to JavaScript as `onButton` events, named by
/// position like the shared map in @deephaus/shared (`south` is A on Xbox,
/// Cross on PlayStation). Only new presses are sent; releases and analog
/// movement are not. Controllers stop reporting while the app is in the
/// background, so a pad can't grade cards nobody is looking at.
public class DekkiGameControllerModule: Module {
  private var observers: [NSObjectProtocol] = []
  private var observing = false

  public func definition() -> ModuleDefinition {
    Name("DekkiGameController")

    Events("onButton", "onControllersChanged")

    Function("getControllers") { () -> [String] in
      return GCController.controllers().map(Self.name(of:))
    }

    OnStartObserving {
      DispatchQueue.main.async { self.start() }
    }

    OnStopObserving {
      DispatchQueue.main.async { self.stop() }
    }

    OnDestroy {
      DispatchQueue.main.async { self.stop() }
    }
  }

  private static func name(of controller: GCController) -> String {
    return controller.vendorName ?? controller.productCategory
  }

  private func start() {
    guard !observing else { return }
    observing = true
    let center = NotificationCenter.default
    observers.append(center.addObserver(forName: .GCControllerDidConnect, object: nil, queue: .main) { [weak self] note in
      guard let self, let controller = note.object as? GCController else { return }
      self.attach(controller)
      self.sendControllers()
    })
    observers.append(center.addObserver(forName: .GCControllerDidDisconnect, object: nil, queue: .main) { [weak self] _ in
      self?.sendControllers()
    })
    GCController.controllers().forEach(attach)
    sendControllers()
  }

  private func stop() {
    guard observing else { return }
    observing = false
    observers.forEach(NotificationCenter.default.removeObserver)
    observers.removeAll()
    GCController.controllers().forEach(detach)
  }

  private func sendControllers() {
    sendEvent("onControllersChanged", ["controllers": GCController.controllers().map(Self.name(of:))])
  }

  private func buttons(of controller: GCController) -> [(String, GCControllerButtonInput?)] {
    if let pad = controller.extendedGamepad {
      return [
        ("south", pad.buttonA),
        ("east", pad.buttonB),
        ("west", pad.buttonX),
        ("north", pad.buttonY),
        ("l1", pad.leftShoulder),
        ("r1", pad.rightShoulder),
        ("l2", pad.leftTrigger),
        ("r2", pad.rightTrigger),
        ("select", pad.buttonOptions),
        ("start", pad.buttonMenu),
        ("l3", pad.leftThumbstickButton),
        ("r3", pad.rightThumbstickButton),
        ("dpadUp", pad.dpad.up),
        ("dpadDown", pad.dpad.down),
        ("dpadLeft", pad.dpad.left),
        ("dpadRight", pad.dpad.right),
        // The left stick stands in for the D-pad, as on web.
        ("dpadUp", pad.leftThumbstick.up),
        ("dpadDown", pad.leftThumbstick.down),
        ("dpadLeft", pad.leftThumbstick.left),
        ("dpadRight", pad.leftThumbstick.right),
      ]
    }
    if let pad = controller.microGamepad {
      // Siri Remote and other small pads.
      return [
        ("south", pad.buttonA),
        ("west", pad.buttonX),
        ("start", pad.buttonMenu),
        ("dpadUp", pad.dpad.up),
        ("dpadDown", pad.dpad.down),
        ("dpadLeft", pad.dpad.left),
        ("dpadRight", pad.dpad.right),
      ]
    }
    return []
  }

  private func attach(_ controller: GCController) {
    let name = Self.name(of: controller)
    for (id, input) in buttons(of: controller) {
      input?.pressedChangedHandler = { [weak self] _, _, pressed in
        guard pressed, let self, self.observing else { return }
        self.sendEvent("onButton", ["button": id, "controller": name])
      }
    }
  }

  private func detach(_ controller: GCController) {
    for (_, input) in buttons(of: controller) {
      input?.pressedChangedHandler = nil
    }
  }
}
