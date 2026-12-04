"""Camera: publish frames at 30 Hz."""
import cv2
import rclpy
from rclpy.node import Node


class CameraNode(Node):
    def __init__(self):
        super().__init__('camera_node')
        self.pub = self.create_publisher(Image, '/image', 10)
        self.cap = cv2.VideoCapture(0)
        self.create_timer(0.033, self.capture)

    def capture(self):
        ok, frame = self.cap.read()
        if ok:
            self.pub.publish(frame)
