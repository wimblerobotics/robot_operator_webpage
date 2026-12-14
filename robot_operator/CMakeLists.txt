# Copyright 2026 Wimble Robotics
# SPDX-License-Identifier: Apache-2.0
cmake_minimum_required(VERSION 3.22)
project(robot_operator NONE)

find_package(ament_cmake REQUIRED)
find_package(ament_cmake_python REQUIRED)

ament_python_install_package(${PROJECT_NAME})
install(PROGRAMS scripts/operator_adapter DESTINATION lib/${PROJECT_NAME})
install(DIRECTORY config launch DESTINATION share/${PROJECT_NAME})

# Web app: built here, on the machine that serves it; the output is not
# committed. node_modules lives in web/ (git
# ignored) so `npm run dev` in web/ works for UI development too.
find_program(NPM npm REQUIRED)
set(WEB_DIR ${CMAKE_CURRENT_SOURCE_DIR}/web)
set(WEB_OUT ${CMAKE_CURRENT_BINARY_DIR}/web)
file(GLOB_RECURSE WEB_SOURCES CONFIGURE_DEPENDS ${WEB_DIR}/src/* ${WEB_DIR}/public/*)

# npm ci only when the lockfile changes.
add_custom_command(
  OUTPUT ${CMAKE_CURRENT_BINARY_DIR}/npm_ci.stamp
  COMMAND ${NPM} ci --no-audit --no-fund --loglevel=error
  COMMAND ${CMAKE_COMMAND} -E touch ${CMAKE_CURRENT_BINARY_DIR}/npm_ci.stamp
  WORKING_DIRECTORY ${WEB_DIR}
  DEPENDS ${WEB_DIR}/package.json ${WEB_DIR}/package-lock.json
  COMMENT "operator web app: npm ci")
add_custom_command(
  OUTPUT ${WEB_OUT}/index.html
  COMMAND ${NPM} run --silent build -- --outDir ${WEB_OUT} --emptyOutDir
  WORKING_DIRECTORY ${WEB_DIR}
  DEPENDS ${CMAKE_CURRENT_BINARY_DIR}/npm_ci.stamp ${WEB_SOURCES}
    ${WEB_DIR}/index.html ${WEB_DIR}/vite.config.ts ${WEB_DIR}/tsconfig.json
  COMMENT "operator web app: type check and build")
add_custom_target(web_app ALL DEPENDS ${WEB_OUT}/index.html)
# Asset names are stable (vite.config.ts), so --symlink-install links stay valid.
install(DIRECTORY ${WEB_OUT}/ DESTINATION share/${PROJECT_NAME}/web)

if(BUILD_TESTING)
  find_package(ament_cmake_pytest REQUIRED)
  ament_add_pytest_test(${PROJECT_NAME}_pytest test
    WORKING_DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR}
    TIMEOUT 120)
endif()

ament_package()
