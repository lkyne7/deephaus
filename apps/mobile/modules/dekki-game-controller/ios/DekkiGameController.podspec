Pod::Spec.new do |s|
  s.name           = 'DekkiGameController'
  s.version        = '1.0.0'
  s.summary        = 'Game controller buttons for Dekki study sessions'
  s.description    = 'Reports presses on Apple GameController pads (Xbox, PlayStation, Switch, MFi) to JavaScript.'
  s.license        = 'UNLICENSED'
  s.author         = 'Dekki'
  s.homepage       = 'https://www.deephaus.ai'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'GameController'

  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
