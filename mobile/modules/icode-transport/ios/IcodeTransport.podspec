Pod::Spec.new do |s|
  s.name = 'IcodeTransport'
  s.version = '0.0.1'
  s.summary = 'Pinned HTTPS transport for the iCode mobile gateway'
  s.description = s.summary
  s.license = { :type => 'Apache-2.0' }
  s.author = 'iCode contributors'
  s.homepage = 'https://github.com/icodehq/icode-workbench'
  s.source = { :git => 'https://github.com/icodehq/icode-workbench.git' }
  s.platforms = { :ios => '15.1' }
  s.swift_version = '5.9'
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
end
