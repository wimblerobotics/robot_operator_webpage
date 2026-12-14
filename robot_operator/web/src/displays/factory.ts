// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
//
// Catalog `type` -> display class.

import type { BridgeClient } from '../bridge';
import type { DisplayEntry } from '../catalog';
import type { Display } from './display';
import { ImageDisplay } from './image';
import { OccupancyGridDisplay } from './occupancyGrid';
import { LaserScanDisplay, PointCloud2Display } from './points';
import { MarkerArrayDisplay, PathDisplay, PoseDisplay, RobotModelDisplay } from './shapes';

export function createDisplay(
  entry: DisplayEntry, bridge: BridgeClient, imageOverlay: HTMLElement,
): Display | null {
  switch (entry.type) {
    case 'OccupancyGrid': return new OccupancyGridDisplay(entry, bridge);
    case 'LaserScan': return new LaserScanDisplay(entry, bridge);
    case 'PointCloud2': return new PointCloud2Display(entry, bridge);
    case 'Path': return new PathDisplay(entry, bridge);
    case 'PoseWithCovariance':
    case 'PoseStamped':
    case 'Odometry': return new PoseDisplay(entry, bridge);
    case 'RobotModel': return new RobotModelDisplay(entry, bridge);
    case 'MarkerArray': return new MarkerArrayDisplay(entry, bridge);
    case 'CompressedImage': return new ImageDisplay(entry, bridge, imageOverlay);
    default:
      console.warn(`display type ${entry.type} (${entry.id}) is not supported yet`);
      return null;
  }
}
